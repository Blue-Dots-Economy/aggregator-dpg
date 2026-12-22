/**
 * Worker-side persistence for the campaign job model (#579).
 *
 * The API owns job creation; the worker only reads a job for processing and
 * writes item + job status back. This is a thin Drizzle client against the same
 * `campaign_job` / `campaign_job_item` tables (shared via `@aggregator-dpg/db-schema`)
 * — the cross-app twin of the API's `campaign-job-store`. Kept separate rather
 * than imported to respect the app boundary (the dependency-cruiser forbids
 * apps importing each other); the small `deriveJobStatus` roll-up rule is
 * duplicated for the same reason and must stay in step with the API's copy.
 *
 * @module @aggregator-dpg/worker
 */
import { and, count, eq, lt, or, sql } from 'drizzle-orm';
import {
  campaignJob,
  campaignJobItem,
  type CampaignMetadataPair,
} from '@aggregator-dpg/db-schema/schema';
import { getDb } from '../db.js';

export type CampaignJobStatus = 'queued' | 'processing' | 'partial' | 'completed' | 'failed';
export type CampaignJobItemStatus =
  | 'pending'
  | 'resolved'
  | 'submitted'
  | 'sent'
  | 'skipped_not_owned'
  | 'skipped_no_contact'
  | 'duplicate_active'
  | 'failed';

/** Item statuses that are deliberate no-ops rather than failures. */
export const SKIPPED_ITEM_STATUSES: readonly CampaignJobItemStatus[] = [
  'skipped_not_owned',
  'skipped_no_contact',
  'duplicate_active',
];

/**
 * Statuses a channel handler must never act on again when a job retries.
 * `resolved` is deliberately absent — it means "data fetched", an intermediate
 * step for email (resolve → send) and voice (resolve → submit). Twin of the
 * API-side constant; keep the two in step.
 */
export const TERMINAL_ITEM_STATUSES: readonly CampaignJobItemStatus[] = [
  'submitted',
  'sent',
  'skipped_not_owned',
  'skipped_no_contact',
  'duplicate_active',
  'failed',
];

/** The guard rendered for a SQL `NOT IN (...)`, derived so it can't drift. */
const TERMINAL_SQL_LIST = TERMINAL_ITEM_STATUSES.map((s) => `'${s}'`).join(',');

/** Job statuses a job can no longer move out of. */
export const TERMINAL_JOB_STATUSES: readonly CampaignJobStatus[] = [
  'partial',
  'completed',
  'failed',
];
export type CampaignChannel = 'export' | 'email' | 'voice';

export interface ProcessingJobItem {
  itemId: string;
  action: string | null;
  status: CampaignJobItemStatus;
  /**
   * Provider-generic field name (voice: the Raya batch id) this item was
   * submitted under, if any. Written atomically with `status: 'sent'`
   * by {@link markSubmitted} — its presence is the retry-safety signal the
   * voice handler checks before dispatching, so a resumed job never creates
   * a second batch at the provider. Persisted in the `raya_batch_id` column
   * (a storage detail; the column keeps its original name).
   */
  providerBatchRef: string | null;
}

/** Args for {@link markSubmitted}. */
export interface MarkSubmittedArgs {
  /** The provider batch id this item was submitted under (voice: the Raya batch id). */
  providerBatchRef: string;
  /** External id the submission produced, when the provider returns one synchronously. */
  providerRef?: string;
}

export interface ProcessingJob {
  id: string;
  channel: CampaignChannel;
  status: CampaignJobStatus;
  signalstackOrgId: string;
  metadata: CampaignMetadataPair[];
  content: Record<string, unknown>;
  requestedBy: string;
  requestId: string | null;
  /** Set once the user-visible notification was sent; a retry must not re-send. */
  notifiedAt: Date | null;
  items: ProcessingJobItem[];
}

export interface JobStatusCounts {
  total: number;
  pending: number;
  resolved: number;
  submitted: number;
  sent: number;
  skipped_not_owned: number;
  skipped_no_contact: number;
  duplicate_active: number;
  failed: number;
}

/**
 * Derives the roll-up job status from item counts. Duplicate of the API's
 * `deriveJobStatus` (see module note) — keep the two in step.
 *
 * @param c - The job's item-status tally.
 * @returns The derived job status.
 */
export function deriveJobStatus(c: JobStatusCounts): CampaignJobStatus {
  if (c.pending > 0) return 'processing';
  if (c.total === 0) return 'completed';
  const succeeded = c.resolved + c.submitted + c.sent;
  // Skips are deliberate no-ops, never failures — see the API-side twin.
  if (c.failed === 0) return 'completed';
  if (succeeded === 0) return 'failed';
  return 'partial';
}

/** Loads a job + its items for processing (unscoped — the jobId is trusted). */
export async function getJobForProcessing(jobId: string): Promise<ProcessingJob | null> {
  const rows = await getDb().select().from(campaignJob).where(eq(campaignJob.id, jobId)).limit(1);
  const row = rows[0];
  if (!row) return null;
  const items = await getDb()
    .select()
    .from(campaignJobItem)
    .where(eq(campaignJobItem.jobId, jobId))
    .orderBy(campaignJobItem.createdAt);
  return {
    id: row.id,
    channel: row.channel,
    status: row.status,
    signalstackOrgId: row.signalstackOrgId,
    metadata: row.metadata,
    content: row.content,
    requestedBy: row.requestedBy,
    requestId: row.requestId,
    notifiedAt: row.notifiedAt,
    items: items.map((i) => ({
      itemId: i.itemId,
      action: i.action,
      status: i.status,
      // Map the Drizzle column-mapped field (`raya_batch_id`, unchanged)
      // onto the provider-generic client field.
      providerBatchRef: i.rayaBatchId,
    })),
  };
}

/**
 * Item-status tally for a job (derived, never a stored counter).
 *
 * Both callers that feed this into the `completed` audit row's counts
 * (#617) call `failPendingItems` first, so by the time this runs, no item is
 * left `pending` — every requested item is accounted for in a real bucket
 * rather than silently missing from every count: `campaign-process/index.ts`
 * does it on the final-attempt-failure path (`rollUpStatus` is not reached
 * there), and `jobs/cron-watchdog.ts`'s stalled-job sweep does it before
 * auditing a force-failed job, since `stalled` means the worker died
 * mid-run — leftover `pending` items are the NORMAL case there, not an edge
 * case.
 */
export async function countItems(jobId: string): Promise<JobStatusCounts> {
  const rows = await getDb()
    .select({ status: campaignJobItem.status, n: count() })
    .from(campaignJobItem)
    .where(eq(campaignJobItem.jobId, jobId))
    .groupBy(campaignJobItem.status);
  const counts: JobStatusCounts = {
    total: 0,
    pending: 0,
    resolved: 0,
    submitted: 0,
    sent: 0,
    skipped_not_owned: 0,
    skipped_no_contact: 0,
    duplicate_active: 0,
    failed: 0,
  };
  for (const r of rows) {
    const n = Number(r.n);
    counts[r.status] += n;
    counts.total += n;
  }
  return counts;
}

/** Forward-only item status write — a terminal item is not overwritten. */
export async function markItem(
  jobId: string,
  itemId: string,
  status: CampaignJobItemStatus,
  reason?: string,
  providerRef?: string,
): Promise<void> {
  await getDb()
    .update(campaignJobItem)
    .set({
      status,
      // A skip is not an error: its reason belongs in `skip_reason`.
      skipReason: SKIPPED_ITEM_STATUSES.includes(status) ? (reason ?? null) : null,
      errorReason: SKIPPED_ITEM_STATUSES.includes(status) ? null : (reason ?? null),
      ...(providerRef !== undefined ? { providerRef } : {}),
      updatedAt: new Date(),
      ...(TERMINAL_ITEM_STATUSES.includes(status) ? { completedAt: new Date() } : {}),
    })
    .where(
      and(
        eq(campaignJobItem.jobId, jobId),
        eq(campaignJobItem.itemId, itemId),
        sql.raw(`"campaign_job_item"."status" NOT IN (${TERMINAL_SQL_LIST})`),
      ),
    );
}

/**
 * Records that the voice provider has an item in a batch. Sets `status` to
 * `sent`, stamps `providerBatchRef` (persisted in the `raya_batch_id`
 * column), and optionally `provider_ref`. Forward-only: a no-op when the
 * item is already in a terminal status (the same retry guard as
 * {@link markItem}).
 *
 * `sent` is outside the duplicate-active guard, so the person can be called again later (#1226).
 *
 * @param jobId - The job the item belongs to.
 * @param itemId - The item that was submitted.
 * @param args - The provider batch id (voice: the Raya batch id), and
 *   optionally a provider ref returned synchronously by the submission call.
 */
export async function markSubmitted(
  jobId: string,
  itemId: string,
  args: MarkSubmittedArgs,
): Promise<void> {
  const now = new Date();
  await getDb()
    .update(campaignJobItem)
    .set({
      status: 'sent',
      // `rayaBatchId` here is the Drizzle column-mapped field name (see
      // `db-schema/schema.ts` — the `raya_batch_id` column keeps its
      // original name); `args.providerBatchRef` is the provider-generic
      // client-contract field.
      rayaBatchId: args.providerBatchRef,
      ...(args.providerRef !== undefined ? { providerRef: args.providerRef } : {}),
      updatedAt: now,
      completedAt: now, // 'sent' is always a terminal status
    })
    .where(
      and(
        eq(campaignJobItem.jobId, jobId),
        eq(campaignJobItem.itemId, itemId),
        sql.raw(`"campaign_job_item"."status" NOT IN (${TERMINAL_SQL_LIST})`),
      ),
    );
}

/**
 * Writes the raw provider response captured for a job (voice: the Raya
 * create+start payload), so the campaign manager can render it verbatim.
 *
 * @param jobId - The job to stamp.
 * @param response - Arbitrary provider payload, stored as-is.
 */
export async function setProviderResponse(jobId: string, response: unknown): Promise<void> {
  await getDb()
    .update(campaignJob)
    .set({ providerResponse: response, updatedAt: new Date() })
    .where(eq(campaignJob.id, jobId));
}

/** Stamps `last_progress_at = now()` (watchdog heartbeat). */
export async function heartbeat(jobId: string): Promise<void> {
  await getDb()
    .update(campaignJob)
    .set({ lastProgressAt: new Date() })
    .where(eq(campaignJob.id, jobId));
}

/** Sets the job's roll-up status (+ optional error reason). */
export async function setJobStatus(
  jobId: string,
  status: CampaignJobStatus,
  errorReason?: string,
): Promise<void> {
  await getDb()
    .update(campaignJob)
    .set({
      status,
      ...(errorReason !== undefined ? { errorReason } : {}),
      updatedAt: new Date(),
      ...(TERMINAL_JOB_STATUSES.includes(status) ? { completedAt: new Date() } : {}),
    })
    .where(eq(campaignJob.id, jobId));
}

/** `rollUpStatus`'s return shape: the derived status plus the tally it was derived from (#617). */
export interface RollUpResult {
  status: CampaignJobStatus;
  counts: JobStatusCounts;
}

/**
 * Derives + persists the job's roll-up status from its item counts.
 *
 * Returns the counts alongside the status (rather than the status alone) so
 * a caller that needs both — the `completed` audit write (#617) is the
 * motivating case — does not have to issue a second `countItems` query.
 */
export async function rollUpStatus(jobId: string): Promise<RollUpResult> {
  const counts = await countItems(jobId);
  const status = deriveJobStatus(counts);
  await setJobStatus(jobId, status);
  return { status, counts };
}

/** The `completed` audit row's outcome-count columns (#617 §3). */
export interface AuditCounts {
  resolvedCount: number;
  skippedCount: number;
  failedCount: number;
  sentCount: number;
}

/**
 * Maps a job's item-status tally onto the `completed` audit row's outcome
 * counts (#617).
 *
 * `resolvedCount` aggregates `resolved` (export: decrypted, ready to ship)
 * AND `submitted` (voice items created before #1269 end at `submitted`; newer
 * ones end at `sent` and are counted in `sentCount`) — handing a contact to the
 * provider IS the release, so it must be counted, or a fully successful
 * voice campaign would audit as `outcome: 'succeeded'` with every count at
 * zero, which reads as "measured and nothing happened" rather than "not
 * measured". `sentCount` counts items handed over for delivery: export and
 * email items, and voice items from #1269 on (handed to the provider, not a
 * confirmed call). This mirrors `deriveJobStatus`'s own
 * `succeeded = resolved + submitted + sent` grouping, so the counts and the
 * derived status agree about what counts as a release.
 *
 * `skippedCount` aggregates every status that is a deliberate no-op rather
 * than a release: `skipped_not_owned` (the org doesn't own the item),
 * `skipped_no_contact` (owned, but no usable contact field), and
 * `duplicate_active` (de-duplicated against an already-active send). None of
 * those three ever reached a participant, so they are counted together as
 * "skipped" rather than split across the fixed audit-row columns.
 *
 * @param counts - The job's item-status tally (`countItems`/`rollUpStatus`).
 * @returns The four outcome-count fields the audit row's `CompletedAuditInput` accepts.
 */
export function toAuditCounts(counts: JobStatusCounts): AuditCounts {
  return {
    resolvedCount: counts.resolved + counts.submitted,
    skippedCount: counts.skipped_not_owned + counts.skipped_no_contact + counts.duplicate_active,
    failedCount: counts.failed,
    sentCount: counts.sent,
  };
}

/**
 * Stamps the job's notification as sent, so a retry cannot deliver a second
 * working pre-signed link to the same participant PII.
 *
 * @param jobId - The job whose notification was delivered.
 */
export async function setNotifiedAt(jobId: string): Promise<void> {
  await getDb()
    .update(campaignJob)
    .set({ notifiedAt: new Date(), updatedAt: new Date() })
    .where(eq(campaignJob.id, jobId));
}

/**
 * Fails every item still `pending` on a job that has exhausted its retries, so
 * the derived counts account for all requested items instead of leaving rows
 * in a non-terminal status no later run will touch. Voice items still
 * `resolved` are failed too: Raya never took them, and a `resolved` row stays
 * in the active-dedup index, so that person would come back as
 * `duplicate_active` in every later campaign. Other channels keep `resolved`
 * (data was decrypted, which the audit counts).
 *
 * @param jobId - The job that ran out of attempts.
 * @param errorReason - Reason recorded on each item.
 */
export async function failPendingItems(jobId: string, errorReason: string): Promise<void> {
  await getDb()
    .update(campaignJobItem)
    .set({ status: 'failed', errorReason, updatedAt: new Date() })
    .where(
      and(
        eq(campaignJobItem.jobId, jobId),
        or(
          eq(campaignJobItem.status, 'pending'),
          and(eq(campaignJobItem.channel, 'voice'), eq(campaignJobItem.status, 'resolved')),
        ),
      ),
    );
}

/** Ids of `processing` jobs whose `last_progress_at` is older than the cutoff. */
export async function claimStalledJobs(olderThanSeconds: number): Promise<string[]> {
  const rows = await getDb()
    .select({ id: campaignJob.id })
    .from(campaignJob)
    .where(
      and(
        eq(campaignJob.status, 'processing'),
        lt(campaignJob.lastProgressAt, sql`now() - make_interval(secs => ${olderThanSeconds})`),
      ),
    );
  return rows.map((r) => r.id);
}
