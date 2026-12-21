/**
 * Voice-channel handler for the unified campaign-process worker
 * (aggregator-dpg#577).
 *
 * Runs one `campaign_job` with `channel: 'voice'`: decrypts the job's still-open
 * items (chunked, contact projection = name/phone + the requested item_state
 * variables), builds a single Raya dispatch batch from every resolved item
 * that has a phone number, and persists the provider's per-contact accept/
 * reject outcome back onto the items. This is a one-shot dispatch (create +
 * start) — there is deliberately no polling or reconciliation here; once
 * contacts are submitted, Raya owns the downstream call outcome.
 *
 * Retry safety: `markSubmitted` writes `status: 'sent'` and
 * `providerBatchRef` (persisted in the `raya_batch_id` column) in the same
 * statement, so the presence of a `providerBatchRef` on any item is proof a
 * prior attempt already created a batch at the provider. This handler never
 * re-dispatches once that's true — but it does not simply no-op: any item
 * still `resolved` (decrypted before the crash, never persisted after) is
 * resumed by marking it `sent` under the already-known batch id,
 * best-effort. Without this, a `resolved` item counts as "succeeded" in
 * `deriveJobStatus`, so `runCampaignJob` would roll the job straight to
 * `completed`/`partial` in the SAME attempt — and since the watchdog only
 * reconciles `processing` jobs, that item would stay `resolved` with no
 * `providerBatchRef` forever. The resume is best-effort (it
 * cannot know whether Raya actually accepted or rejected that specific
 * contact — the accepted/rejected split from the crashed attempt's dispatch
 * call was never persisted); the campaign manager polls Raya directly for
 * the real per-contact outcome. Items already in a terminal status
 * (sent/failed/skipped/duplicate_active) are never re-decrypted or
 * re-included in a new batch.
 *
 * That guard only closes the window AFTER a `providerBatchRef` is durably
 * written — and only `markSubmitted` writes one (`setProviderResponse`
 * never does), so the accepted-items `markSubmitted` loop deliberately runs
 * BEFORE `setProviderResponse` (I3): the item writes close the retry-safety
 * window as early as possible, so a crash between them and
 * `setProviderResponse` still leaves the guard armed on retry (resume, not
 * re-dispatch) — only the non-PII audit payload is left missing.
 * `dispatch()` itself is two non-atomic HTTP calls (create, then start) with
 * no client idempotency key, and its outcome is only persisted by this
 * handler's own writes afterwards — so there remains a genuine,
 * un-closeable crash window: if the worker process dies after `dispatch()`
 * returns success but before the FIRST `markSubmitted` call commits, no item
 * yet carries a `providerBatchRef`, the guard above does not engage, and a
 * retry will call `dispatch()` again — creating a second batch and placing
 * duplicate live calls to the same recipients (I4 in `raya.ts`'s `dispatch()`
 * narrows this further by reusing an already-created batch when one is
 * found under the deterministic name, but the window between "create
 * succeeded" and "the first local write commits" is inherent to
 * fire-and-record against a provider with no idempotency key, not a bug
 * this handler can close from its own side).
 *
 * A *deterministic* dispatch failure (Raya rejects the create or start
 * request itself — bad key, or a required start field the caller omitted,
 * e.g. `max_concurrent_calls`/`selected_statuses`, aggregator-dpg#577 spec
 * §8.1) is different: retrying the identical request would fail identically,
 * and since create can succeed before start 400s, a BullMQ retry would mint
 * a fresh orphan batch at Raya on every attempt. So `AuthError`/
 * `ValidationError` from `dispatch()` are treated as TERMINAL — the
 * dispatched items are marked `failed` with Raya's specific reason and the
 * handler returns normally (no throw, no BullMQ retry, no orphan
 * multiplication). Only a transient failure (`UpstreamError`: 5xx, network,
 * exhausted retries) still throws to retry.
 *
 * Never logs contact PII (name/phone/variables) — only counts and item ids.
 * Belongs to `@aggregator-dpg/worker`.
 */
import { z } from 'zod';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import {
  AuthError,
  ValidationError,
  type BaseError,
} from '@aggregator-dpg/shared-primitives/errors';
import { normalisePhone } from '@aggregator-dpg/shared-primitives/phone';
import type {
  SignalStackDecryptedProfileRow,
  SignalStackDecryptedProfiles,
  SignalStackFetchDecryptedProfilesQuery,
} from '@aggregator-dpg/signalstack-writer/interface';
import type { VoiceContact, VoiceProviderBase } from '@aggregator-dpg/voice-provider/interface';
import { TERMINAL_ITEM_STATUSES, type ProcessingJob } from '../campaign-job-client.js';
import { chunkArray, truncateReason, type CampaignJobDeps } from './index.js';

/** Voice collaborators — narrow so the handler is trivially faked (see the export twin, `ExportCollaborators`). */
export interface VoiceCollaborators {
  fetchDecryptedProfiles: (
    q: SignalStackFetchDecryptedProfilesQuery,
  ) => Promise<Result<SignalStackDecryptedProfiles, BaseError>>;
  provider: VoiceProviderBase;
}

/**
 * Minimal twin of `apps/api/src/campaign/voice-content.ts`'s `VoiceContent`
 * (only the fields this handler reads). The worker has no `@aggregator-dpg/api`
 * workspace dependency — apps don't import each other's `src`, the same
 * app-boundary constraint `campaign-job-client.ts` documents for its
 * `deriveJobStatus` twin — so this is duplicated rather than imported.
 * `job.content` was already validated against `voiceContentSchema` by the API
 * at job-creation time; this reads the trusted JSONB shape.
 */
interface VoiceJobContent {
  agent_id: string;
  batch_name?: string;
  variables?: string[];
  schedule?: unknown;
  max_retries?: number;
  retry_after_hrs?: number;
  max_concurrent_calls?: number;
  selected_statuses?: string[];
}

/** Raya start-options passthrough keys — twin of `voice-content.ts`'s `START_KEYS`. */
const START_OPTION_KEYS = [
  'schedule',
  'max_retries',
  'retry_after_hrs',
  'max_concurrent_calls',
  'selected_statuses',
] as const;

/**
 * Extracts Raya start options from the voice content, forwarding only the
 * keys actually present — twin of `voice-content.ts`'s `voiceStartOptions`.
 *
 * @param content - The parsed voice job content.
 * @returns Record with only the supplied passthrough keys.
 */
function voiceStartOptions(content: VoiceJobContent): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of START_OPTION_KEYS) {
    const value = content[key];
    if (value !== undefined) out[key] = value;
  }
  return out;
}

/**
 * Reads + minimally validates the voice job's `content` JSONB.
 *
 * @param content - The job's raw `content` column.
 * @returns The typed voice content.
 * @throws {Error} If `agent_id` is missing — a malformed row the API's
 *   `voiceContentSchema` should never have let through. Retrying will not fix
 *   this, but it must surface loudly rather than dispatch to an empty agent.
 */
function parseVoiceContent(content: Record<string, unknown>): VoiceJobContent {
  const agentId = content['agent_id'];
  if (typeof agentId !== 'string' || agentId.length === 0) {
    throw new Error('campaign voice job content missing agent_id');
  }
  return content as unknown as VoiceJobContent;
}

/**
 * Flattens a decrypted item's `item_state` into the string-only variable map
 * Raya's call templates expect. Non-scalar values (arrays/objects) are
 * JSON-stringified rather than coerced to `"[object Object]"`; `null`/
 * `undefined` entries are dropped rather than becoming the literal string
 * `"null"`/`"undefined"`.
 *
 * @param itemState - The decrypted item's `item_state`.
 * @returns Flattened `{ key: string }` call variables.
 */
function flattenVariables(itemState: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(itemState)) {
    if (value === null || value === undefined) continue;
    if (typeof value === 'string') out[key] = value;
    else if (typeof value === 'number' || typeof value === 'boolean') out[key] = String(value);
    else out[key] = JSON.stringify(value);
  }
  return out;
}

const RejectedContactsSchema = z.array(z.object({ ref: z.string(), error: z.string() }));

const RowErrorsSchema = z
  .array(z.object({ row: z.number(), field: z.string().optional(), message: z.string() }))
  .min(1);

/** Name sent when the profile's name has nothing Raya accepts. */
const DEFAULT_CONTACT_NAME = 'User';

/** Raya takes a 10-digit number plus its country code. */
const RAYA_PHONE_DIGITS = 10;

/** A country calling code: 1-3 digits, never starting with 0 (ITU E.164). */
const COUNTRY_CODE_REGEX = /^[1-9]\d{0,2}$/;

/** Job-id characters added to a caller's batch name. */
const BATCH_NAME_JOB_ID_CHARS = 8;

const INVALID_NAME_CHARS_REGEX = /[^A-Za-z. ]+/g;

/**
 * The Raya batch name. A caller's name gets a job-id suffix so a retry's
 * batch lookup never matches another job's batch.
 *
 * @param job - The job being processed.
 * @param callerName - `content.batch_name`, if the caller sent one.
 * @returns The batch name; always carries the job id.
 */
function batchNameFor(job: ProcessingJob, callerName: string | undefined): string {
  if (!callerName) return `campaign-${job.id}`;
  return `${callerName}-${job.id.slice(0, BATCH_NAME_JOB_ID_CHARS)}`;
}

/**
 * The name Raya accepts: letters, spaces and dots only.
 *
 * @param raw - The profile's name.
 * @returns The cleaned name, or `undefined` when no letter is left.
 */
function toRayaName(raw: string | null | undefined): string | undefined {
  const cleaned = (raw ?? '').replace(INVALID_NAME_CHARS_REGEX, ' ').replace(/\s+/g, ' ').trim();
  return /[A-Za-z]/.test(cleaned) ? cleaned : undefined;
}

/**
 * Splits a stored phone into Raya's 10-digit number and country code.
 *
 * This release has no per-country phone metadata, so the last 10 digits are
 * the number and the 1-3 digits before them the country code (never starting
 * with 0, so a trunk-prefixed `0XXXXXXXXXX` is refused). That is right
 * for India (`+91` + 10 digits), where a bare 10-digit number is also read,
 * and for any country whose numbers have 10 digits. A number that does not
 * split that way is skipped as `invalid_phone` rather than sent wrong.
 *
 * @param raw - The decrypted phone.
 * @returns The two parts, or `null` when the number does not fit.
 */
function toRayaPhone(raw: string): { phone: string; countryCode: string } | null {
  const normalised = normalisePhone(raw);
  if (!normalised.ok) return null;
  const digits = normalised.value.slice(1);
  const countryCode = digits.slice(0, -RAYA_PHONE_DIGITS);
  if (!COUNTRY_CODE_REGEX.test(countryCode)) return null;
  return { phone: digits.slice(-RAYA_PHONE_DIGITS), countryCode };
}

/**
 * Reads the per-contact reasons the provider attached to a refused batch.
 *
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @returns Reason by contact ref; empty when none were attached.
 */
function getRejectedReasons(error: BaseError): Map<string, string> {
  const parsed = RejectedContactsSchema.safeParse(error.details?.['rejected']);
  return new Map(
    parsed.success ? parsed.data.map((rejection) => [rejection.ref, rejection.error]) : [],
  );
}

/**
 * Reads the provider's row errors (no contact values) for logging.
 *
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @returns The row errors, or `undefined` when there are none.
 */
function getRowErrors(error: BaseError): z.infer<typeof RowErrorsSchema> | undefined {
  const parsed = RowErrorsSchema.safeParse(error.details?.['rowErrors']);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Builds a human-readable failure reason from a deterministic dispatch error
 * (`AuthError`/`ValidationError`), preferring the specific message Raya's
 * response body carries (e.g. `"max_concurrent_calls is required"`) over the
 * adapter's generic `"raya /batch/{id}/start returned 400"` — so the
 * campaign manager sees the real cause, not just an HTTP status summary.
 * `raya.ts` attaches the raw response text as `error.details.body`; this
 * best-effort-parses it as JSON and extracts the top-level `message` field
 * (Raya's observed error-body shape).
 *
 * C1 (PII leak, fixed): the raw response body is NEVER included in the
 * returned reason, whether or not it parses as JSON. A Raya 400 body can
 * carry `errors[].value` (a raw rejected phone/name) and `data[]` (an echo
 * of every submitted contact row) — both PII, and both would otherwise land
 * in `campaign_job_item.error_reason`, a column the campaign manager reads
 * verbatim. Only `error.message` (the adapter's own message) and, when
 * present, the body's own top-level `message` field (a short, Raya-authored
 * human reason — never itself a raw contact field) are ever used. If the
 * body isn't JSON, or parses without a usable top-level `message`, this
 * falls back to `error.message` alone — never the raw body text.
 *
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @returns A reason string for `campaign_job_item.error_reason`, bounded by {@link truncateReason}.
 */
function describeDispatchFailure(error: BaseError): string {
  // A 4xx carries Raya's message already parsed and phone-masked (#1269).
  const message = error.details?.['message'];
  if (typeof message === 'string' && message.length > 0) {
    return truncateReason(`${error.message}: ${message}`);
  }
  const body = error.details?.['body'];
  if (typeof body === 'string' && body.length > 0) {
    try {
      const parsed = JSON.parse(body) as Record<string, unknown>;
      const parsedMessage = parsed['message'];
      if (typeof parsedMessage === 'string' && parsedMessage.length > 0) {
        return truncateReason(`${error.message}: ${parsedMessage}`);
      }
    } catch {
      // Non-JSON body — fall through. Never persist the raw body text below;
      // it may carry `errors[].value`/`data[]` PII (see the module note).
    }
  }
  return truncateReason(error.message);
}

/** Shared log fields stamped on every `campaign.voice` log line for one job. */
interface VoiceLogBase {
  operation: 'campaign.voice';
  job_id: string;
  org_id: string;
}

/**
 * Handles a failed `dispatch()` call. A deterministic client-side rejection
 * (`AuthError`/`ValidationError`) is terminal — see the module note on why
 * retrying would multiply orphan batches at Raya: it marks every dispatched
 * contact `failed` with Raya's specific reason and returns normally so the
 * caller can return too (no throw, no BullMQ retry). Any other error
 * (`UpstreamError`: 5xx/network/exhausted retries) is transient and is
 * re-thrown so BullMQ retries the job.
 *
 * @param job - The job being processed.
 * @param deps - Injected job-client + logger.
 * @param contacts - The contacts included in the failed dispatch call.
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @param base - Shared log fields for this job (`operation`/`job_id`/`org_id`).
 * @throws {Error} Re-throws (wrapped) for a transient dispatch failure.
 */
async function handleDispatchFailure(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  contacts: VoiceContact[],
  error: BaseError,
  base: VoiceLogBase,
): Promise<void> {
  if (!(error instanceof AuthError || error instanceof ValidationError)) {
    // Transient (UpstreamError: 5xx/network/exhausted retries) — retryable.
    throw new Error(`campaign voice dispatch failed: ${error.code}: ${error.message}`);
  }
  // Deterministic client-side rejection — see the module note on why this is
  // terminal rather than retried (create may already have succeeded before
  // start 400'd; retrying would multiply orphan batches at Raya). No
  // providerResponse is available on this path — dispatch() failed before
  // returning one — so there's nothing to persist there beyond the per-item
  // reason.
  // A contact Raya refused gets its own reason; the others say they were held
  // back by someone else's row.
  const reason = describeDispatchFailure(error);
  const reasonsByRef = getRejectedReasons(error);
  const heldBackReason =
    reasonsByRef.size > 0
      ? truncateReason(
          `not sent: the provider refused the batch because of other participants (${reason})`,
        )
      : reason;
  for (const contact of contacts) {
    const ownReason = reasonsByRef.get(contact.ref);
    await deps.client.markItem(
      job.id,
      contact.ref,
      'failed',
      ownReason ? truncateReason(ownReason) : heldBackReason,
    );
  }
  const providerMessage = error.details?.['message'];
  const rowErrors = getRowErrors(error);
  deps.log.warn({
    ...base,
    status: 'failed',
    reason: 'dispatch_rejected',
    error_code: error.code,
    error_type: error.constructor.name,
    error: error.message,
    ...(typeof providerMessage === 'string' ? { provider_message: providerMessage } : {}),
    ...(rowErrors ? { provider_row_errors: rowErrors } : {}),
    dispatched: contacts.length,
    rejected: reasonsByRef.size,
  });
}

/**
 * Marks the rows Raya refused as `failed` so the rest can be sent again.
 *
 * Raya creates no batch when any row is invalid, so without this the valid
 * contacts would never be called.
 *
 * @param job - The job being processed.
 * @param deps - Injected job-client + logger.
 * @param contacts - The contacts in the refused dispatch.
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @param base - Shared log fields for this job.
 * @returns The contacts to send again, or `undefined` when there is nothing to resend.
 */
async function dropRejectedContacts(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  contacts: VoiceContact[],
  error: BaseError,
  base: VoiceLogBase,
): Promise<VoiceContact[] | undefined> {
  if (!(error instanceof ValidationError)) return undefined;
  const reasonsByRef = getRejectedReasons(error);
  const remaining = contacts.filter((contact) => !reasonsByRef.has(contact.ref));
  if (reasonsByRef.size === 0 || remaining.length === 0) return undefined;

  const sentRefs = new Set(contacts.map((contact) => contact.ref));
  for (const [ref, reason] of reasonsByRef) {
    if (sentRefs.has(ref))
      await deps.client.markItem(job.id, ref, 'failed', truncateReason(reason));
  }
  const rowErrors = getRowErrors(error);
  deps.log.warn({
    ...base,
    status: 'failed',
    reason: 'rows_rejected_resending',
    rejected: contacts.length - remaining.length,
    resending: remaining.length,
    ...(rowErrors ? { provider_row_errors: rowErrors } : {}),
  });
  return remaining;
}

/**
 * Builds Raya contacts from the decrypted rows, marking rows without a usable
 * phone `skipped_no_contact` (`no_phone` or `invalid_phone`).
 *
 * @param job - The job being processed.
 * @param deps - Injected job-client + logger.
 * @param rows - The decrypted rows of owned items.
 * @param base - Shared log fields for this job.
 * @returns The contacts to dispatch and how many were sent with the default name.
 */
async function buildContacts(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  rows: SignalStackDecryptedProfileRow[],
  base: VoiceLogBase,
): Promise<{ contacts: VoiceContact[]; namesDefaulted: number }> {
  const contacts: VoiceContact[] = [];
  let namesDefaulted = 0;
  let invalidPhones = 0;
  for (const row of rows) {
    const rawPhone = row.contact?.phone?.value;
    if (!rawPhone || rawPhone.trim().length === 0) {
      await deps.client.markItem(job.id, row.item_id, 'skipped_no_contact', 'no_phone');
      continue;
    }
    const phone = toRayaPhone(rawPhone);
    if (!phone) {
      invalidPhones += 1;
      await deps.client.markItem(job.id, row.item_id, 'skipped_no_contact', 'invalid_phone');
      continue;
    }
    const name = toRayaName(row.contact?.name?.value);
    if (!name) namesDefaulted += 1;
    contacts.push({
      ref: row.item_id,
      name: name ?? DEFAULT_CONTACT_NAME,
      phone: phone.phone,
      countryCode: phone.countryCode,
      variables: flattenVariables(row.item_state),
    });
  }
  if (invalidPhones > 0) {
    deps.log.warn({ ...base, status: 'skipped', reason: 'invalid_phone', count: invalidPhones });
  }
  if (namesDefaulted > 0) {
    deps.log.warn({
      ...base,
      status: 'success',
      reason: 'name_defaulted',
      default_name: DEFAULT_CONTACT_NAME,
      count: namesDefaulted,
    });
  }
  return { contacts, namesDefaulted };
}

/**
 * Decrypts every still-open item on the job (chunked), marking each
 * `resolved`/`skipped_not_owned` as it goes and beating the heartbeat per
 * chunk. Items already in a terminal status (sent, failed, skipped,
 * duplicate_active) are excluded from the request entirely — a retry never
 * re-decrypts or re-dispatches them. Re-throws on a transient decrypt
 * failure so BullMQ retries.
 *
 * @param job - The job being processed.
 * @param deps - Injected collaborators (client, config).
 * @param voice - The voice collaborators (already null-checked by the caller).
 * @param fields - `item_state` field projection (`content.variables`); `undefined` = full item_state.
 * @returns The resolved profile rows (owned items only).
 */
async function decryptVoiceItems(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  voice: VoiceCollaborators,
  fields: string[] | undefined,
): Promise<SignalStackDecryptedProfileRow[]> {
  const openItemIds = job.items
    .filter((i) => !TERMINAL_ITEM_STATUSES.includes(i.status))
    .map((i) => i.itemId);
  const resolvedRows: SignalStackDecryptedProfileRow[] = [];

  for (const chunk of chunkArray(openItemIds, deps.config.decryptChunk)) {
    const query: SignalStackFetchDecryptedProfilesQuery = {
      actingOrgId: job.signalstackOrgId,
      itemIds: chunk,
      contact: ['name', 'phone'],
      ...(fields ? { fields } : {}),
      ...(job.requestId ? { requestId: job.requestId } : {}),
    };
    const result = await voice.fetchDecryptedProfiles(query);
    if (!result.success) {
      throw new Error(
        `campaign voice decrypt failed: ${result.error.code}: ${result.error.message}`,
      );
    }
    const { profiles, skipped } = result.value;

    for (const p of profiles) {
      resolvedRows.push(p);
      await deps.client.markItem(job.id, p.item_id, 'resolved');
    }
    for (const missing of skipped) {
      await deps.client.markItem(job.id, missing, 'skipped_not_owned', 'not_owned_by_org');
    }
    await deps.client.heartbeat(job.id);
  }
  return resolvedRows;
}

/**
 * Runs the voice channel for one job: chunked decrypt → contact build →
 * single Raya dispatch → per-item accept/reject persist. No polling or
 * reconciliation — the roll-up (in `runCampaignJob`) derives the job status
 * from whatever item statuses this leaves behind.
 *
 * @param job - The job to process (`job.channel === 'voice'`).
 * @param deps - Injected job-client, voice collaborators, config, logger.
 * @throws {Error} If `deps.voice` is not wired, decrypt fails, or the
 *   provider dispatch itself fails (all retryable via BullMQ).
 */
export async function runVoiceForJob(job: ProcessingJob, deps: CampaignJobDeps): Promise<void> {
  const voice = deps.voice;
  if (!voice) {
    throw new Error('campaign voice channel requires voice collaborators (deps.voice)');
  }
  const base: VoiceLogBase = {
    operation: 'campaign.voice',
    job_id: job.id,
    org_id: job.signalstackOrgId,
  };

  // Retry-safety guard: a raya_batch_id proves a batch was already created on
  // a prior attempt (see module note) — never dispatch a second one. Resume
  // the persist instead of a bare no-op: mark every item still `resolved`
  // (decrypted but never persisted before the crash) sent under the
  // known batch, so it stops silently reading as "succeeded" with no
  // raya_batch_id.
  const existingBatchId = job.items.find((i) => i.providerBatchRef)?.providerBatchRef;
  if (existingBatchId) {
    const unresolved = job.items.filter((i) => i.status === 'resolved');
    for (const item of unresolved) {
      await deps.client.markSubmitted(job.id, item.itemId, { providerBatchRef: existingBatchId });
    }
    deps.log.info({
      ...base,
      status: 'skipped',
      reason: 'batch_already_created',
      resumed: unresolved.length,
    });
    return;
  }

  const content = parseVoiceContent(job.content);
  const resolvedRows = await decryptVoiceItems(job, deps, voice, content.variables);

  const { contacts, namesDefaulted } = await buildContacts(job, deps, resolvedRows, base);

  if (contacts.length === 0) {
    // Every resolved item lacked a phone (or nothing was owned) — the marks
    // above already account for them; the roll-up derives the job status.
    deps.log.warn({ ...base, status: 'skipped', reason: 'no_contactable_items', dispatched: 0 });
    return;
  }

  const dispatch = (batch: VoiceContact[]) =>
    voice.provider.dispatch({
      agentRef: content.agent_id,
      batchName: batchNameFor(job, content.batch_name),
      contacts: batch,
      startOptions: voiceStartOptions(content),
      // I4 batch-reuse hint: only ask the provider to look up an existing
      // batch on a BullMQ retry (attempt > 1) — on a first attempt no batch
      // under this deterministic name can exist yet (it carries the job id).
      // Unknown attempt (no `deps.attempt` injected) is NOT treated as a retry,
      // matching this module's other "unknown = not final" defaults.
      reuseExisting: (deps.attempt?.attempt ?? 1) > 1,
    });
  // Raya refuses the whole batch when any row is invalid: fail those rows and
  // send the rest once more.
  let sentContacts = contacts;
  let result = await dispatch(sentContacts);
  if (!result.success) {
    const remaining = await dropRejectedContacts(job, deps, sentContacts, result.error, base);
    if (remaining) {
      sentContacts = remaining;
      result = await dispatch(sentContacts);
    }
  }
  if (!result.success) {
    if (namesDefaulted > 0) {
      await deps.client.setProviderResponse(job.id, { names_defaulted: namesDefaulted });
    }
    await handleDispatchFailure(job, deps, sentContacts, result.error, base);
    return;
  }

  // Mark rejected items first: a retry marks every item still `resolved` as
  // sent. Then accepted items, BEFORE `setProviderResponse` (I3): only
  // `markSubmitted` stores the `providerBatchRef` the retry guard at the top
  // of this function checks, so a crash after the provider accepted the batch
  // resumes instead of dialling everyone again.
  for (const rejection of result.value.rejected) {
    await deps.client.markItem(job.id, rejection.ref, 'failed', rejection.error);
  }
  for (const ref of result.value.accepted) {
    await deps.client.markSubmitted(job.id, ref, {
      providerBatchRef: result.value.providerBatchRef,
    });
  }
  await deps.client.setProviderResponse(job.id, {
    ...result.value.providerResponse,
    ...(namesDefaulted > 0 ? { names_defaulted: namesDefaulted } : {}),
  });

  deps.log.info({
    ...base,
    status: 'success',
    dispatched: sentContacts.length,
    accepted: result.value.accepted.length,
    rejected: result.value.rejected.length,
  });
}
