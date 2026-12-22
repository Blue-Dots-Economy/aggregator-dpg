/**
 * Campaign voice channel in `@aggregator-dpg/worker`.
 *
 * Runs one `voice` job: decrypt the open items (name, phone and the requested
 * item_state variables), build one Raya batch from items with a phone number,
 * dispatch it (create + start), and store each contact's accept or reject.
 * There is no polling; Raya owns the call outcome after dispatch.
 *
 * Retry safety: `markSubmitted` writes `sent` and `providerBatchRef` in one
 * statement, so any item with a `providerBatchRef` means a batch already exists.
 * On retry the handler does not dispatch again; it marks items still `resolved`
 * as `sent` under that batch. Accepted items are marked before
 * `setProviderResponse` so the guard is set as early as possible.
 *
 * Known gap: if the worker dies after `dispatch()` succeeds but before the first
 * `markSubmitted` commits, a retry dispatches again. Raya has no idempotency key;
 * `reuseExisting` narrows this window on retries.
 *
 * When Raya refuses some rows, those items are marked `failed` and the rest are
 * sent once more without them.
 *
 * `AuthError` and `ValidationError` from `dispatch()` are terminal: the items
 * are marked `failed` with Raya's reason and the job is not retried, since a
 * retry would create another orphan batch. `UpstreamError` throws so BullMQ retries.
 *
 * Never logs contact PII; only counts and item ids.
 */
import { z } from 'zod';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import {
  AuthError,
  ValidationError,
  type BaseError,
} from '@aggregator-dpg/shared-primitives/errors';
import type {
  SignalStackDecryptedProfileRow,
  SignalStackDecryptedProfiles,
  SignalStackFetchDecryptedProfilesQuery,
} from '@aggregator-dpg/signalstack-writer/interface';
import type { VoiceContact, VoiceProviderBase } from '@aggregator-dpg/voice-provider/interface';
import { TERMINAL_ITEM_STATUSES, type ProcessingJob } from '../campaign-job-client.js';
import { chunkArray, truncateReason, type CampaignJobDeps } from './index.js';
import { splitStoredPhone } from '@aggregator-dpg/shared-primitives/phone';
import { parseKnownPhone } from '../phone.js';

/** Voice collaborators (decrypt + provider). */
export interface VoiceCollaborators {
  fetchDecryptedProfiles: (
    q: SignalStackFetchDecryptedProfilesQuery,
  ) => Promise<Result<SignalStackDecryptedProfiles, BaseError>>;
  provider: VoiceProviderBase;
}

/**
 * The voice job content fields this handler reads.
 *
 * Mirrors the field types of the API's `voiceContentSchema`, since apps do not
 * import each other. The API applies the full checks when the job is created.
 */
const VoiceJobContentSchema = z.object({
  agent_id: z.string().min(1),
  batch_name: z.string().optional(),
  variables: z.array(z.string()).optional(),
  schedule: z.unknown().optional(),
  max_retries: z.number().optional(),
  retry_after_hrs: z.number().optional(),
  max_concurrent_calls: z.number().optional(),
  selected_statuses: z.array(z.string()).optional(),
});

type VoiceJobContent = z.infer<typeof VoiceJobContentSchema>;

/** Raya start-option keys passed through. Matches the API's `START_KEYS`. */
const START_OPTION_KEYS = [
  'schedule',
  'max_retries',
  'retry_after_hrs',
  'max_concurrent_calls',
  'selected_statuses',
] as const;

/**
 * Contact statuses Raya calls when the request names none. Raya's start call
 * refuses a request without `selected_statuses`; `Pending` means "not called yet".
 */
const DEFAULT_SELECTED_STATUSES = ['Pending'];

/**
 * Returns the Raya start options present in the voice content, with
 * `selected_statuses` defaulting to {@link DEFAULT_SELECTED_STATUSES}.
 *
 * @param content - The parsed voice job content.
 * @returns Record with only the supplied passthrough keys, plus `selected_statuses`.
 */
function voiceStartOptions(content: VoiceJobContent): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of START_OPTION_KEYS) {
    const value = content[key];
    if (value !== undefined) out[key] = value;
  }
  if (!content.selected_statuses?.length) out.selected_statuses = DEFAULT_SELECTED_STATUSES;
  return out;
}

/**
 * Validates the voice job's `content` JSONB.
 *
 * @param content - The job's raw `content` column.
 * @returns The typed voice content.
 * @throws {Error} If `agent_id` is missing or a field has the wrong type. The message names the fields only.
 */
function parseVoiceContent(content: Record<string, unknown>): VoiceJobContent {
  const parsed = VoiceJobContentSchema.safeParse(content);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) => (issue.path.length > 0 ? issue.path.join('.') : '(root)'))
      .join(', ');
    throw new Error(`campaign voice job content invalid: ${fields}`);
  }
  return parsed.data;
}

/**
 * Flattens `item_state` into the string-only variable map Raya expects.
 *
 * Arrays and objects are JSON-stringified; null and undefined are dropped.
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

const DEFAULT_CONTACT_NAME = 'User';

const RAYA_PHONE_DIGITS = 10;

const BATCH_NAME_JOB_ID_CHARS = 8;

/** The Raya batch name; a caller's name gets a job id suffix so a retry never matches another job's batch. */
function batchNameFor(job: ProcessingJob, callerName: string | undefined): string {
  if (!callerName) return `campaign-${job.id}`;
  return `${callerName}-${job.id.slice(0, BATCH_NAME_JOB_ID_CHARS)}`;
}

const INVALID_NAME_CHARS_REGEX = /[^A-Za-z. ]+/g;

/** The name Raya accepts, or `undefined` when nothing usable is left. */
function toRayaName(raw: string | null | undefined): string | undefined {
  const cleaned = (raw ?? '').replace(INVALID_NAME_CHARS_REGEX, ' ').replace(/\s+/g, ' ').trim();
  return /[A-Za-z]/.test(cleaned) ? cleaned : undefined;
}

function toRayaPhone(raw: string): { phone: string; countryCode: string } | null {
  const parsed = parseKnownPhone(raw);
  const splitPhone = parsed.ok ? splitStoredPhone(parsed.value) : null;
  if (splitPhone?.nationalNumber.length !== RAYA_PHONE_DIGITS) return null;
  return { phone: splitPhone.nationalNumber, countryCode: splitPhone.countryCallingCode };
}

function getRejectedReasons(error: BaseError): Map<string, string> {
  const parsed = RejectedContactsSchema.safeParse(error.details?.['rejected']);
  return new Map(
    parsed.success ? parsed.data.map((rejection) => [rejection.ref, rejection.error]) : [],
  );
}

function getRowErrors(error: BaseError): z.infer<typeof RowErrorsSchema> | undefined {
  const parsed = RowErrorsSchema.safeParse(error.details?.['rowErrors']);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Builds the item failure reason for a rejected dispatch.
 *
 * Adds the provider's `message` from the error details when present. Never
 * reads any other detail, which can contain contact PII.
 *
 * @param error - The typed error from `VoiceProviderBase.dispatch`.
 * @returns A reason string for `campaign_job_item.error_reason`, bounded by {@link truncateReason}.
 */
function describeDispatchFailure(error: BaseError): string {
  const providerMessage = error.details?.['message'];
  if (typeof providerMessage === 'string' && providerMessage.length > 0) {
    return truncateReason(`${error.message}: ${providerMessage}`);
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
  await Promise.all(
    [...reasonsByRef]
      .filter(([ref]) => sentRefs.has(ref))
      .map(([ref, reason]) => deps.client.markItem(job.id, ref, 'failed', truncateReason(reason))),
  );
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
 * Handles a failed `dispatch()` call.
 *
 * `AuthError` and `ValidationError` mark every contact `failed` and return.
 * Any other error is thrown so BullMQ retries.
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
    // Transient: retry.
    throw new Error(`campaign voice dispatch failed: ${error.code}: ${error.message}`);
  }
  // Rejected request: terminal, since a retry would create another batch.
  const reason = describeDispatchFailure(error);
  const reasonsByRef = getRejectedReasons(error);
  const heldBackReason =
    reasonsByRef.size > 0
      ? truncateReason(
          `not sent: the provider refused the batch because of other participants (${reason})`,
        )
      : reason;
  await Promise.all(
    contacts.map((contact) => {
      const ownReason = reasonsByRef.get(contact.ref);
      return deps.client.markItem(
        job.id,
        contact.ref,
        'failed',
        ownReason ? truncateReason(ownReason) : heldBackReason,
      );
    }),
  );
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
 * Decrypts the job's open items in chunks, marks each, and bumps the heartbeat per chunk.
 *
 * Items in a terminal status are skipped. Throws on a decrypt failure so BullMQ retries.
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
 * Builds Raya contacts from the decrypted rows and marks rows without a usable phone skipped.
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
  const skippedItems: { itemId: string; reason: 'no_phone' | 'invalid_phone' }[] = [];
  for (const row of rows) {
    const rawPhone = row.contact?.phone?.value;
    if (!rawPhone || rawPhone.trim().length === 0) {
      skippedItems.push({ itemId: row.item_id, reason: 'no_phone' });
      continue;
    }
    const phone = toRayaPhone(rawPhone);
    if (!phone) {
      skippedItems.push({ itemId: row.item_id, reason: 'invalid_phone' });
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
  await Promise.all(
    skippedItems.map((item) =>
      deps.client.markItem(job.id, item.itemId, 'skipped_no_contact', item.reason),
    ),
  );
  const invalidPhones = skippedItems.filter((item) => item.reason === 'invalid_phone').length;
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
 * Marks items still `resolved` as sent under the batch a previous attempt created.
 *
 * @param job - The job being processed.
 * @param deps - Injected job-client + logger.
 * @param batchId - The provider batch id already stored on the job's items.
 * @param base - Shared log fields for this job.
 */
async function resumeExistingBatch(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  batchId: string,
  base: VoiceLogBase,
): Promise<void> {
  const unresolved = job.items.filter((i) => i.status === 'resolved');
  await Promise.all(
    unresolved.map((item) =>
      deps.client.markSubmitted(job.id, item.itemId, { providerBatchRef: batchId }),
    ),
  );
  deps.log.info({
    ...base,
    status: 'skipped',
    reason: 'batch_already_created',
    resumed: unresolved.length,
  });
}

/**
 * Stores how many names were sent as the default when no provider response will be saved.
 *
 * @param job - The job being processed.
 * @param deps - Injected job-client.
 * @param namesDefaulted - Contacts sent with the default name.
 */
async function recordNamesDefaulted(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  namesDefaulted: number,
): Promise<void> {
  if (namesDefaulted === 0) return;
  await deps.client.setProviderResponse(job.id, { names_defaulted: namesDefaulted });
}

/**
 * Runs the voice channel for one job.
 *
 * The caller rolls the job status up from the item statuses this leaves.
 *
 * @param job - The job to process (`job.channel === 'voice'`).
 * @param deps - Injected job-client, voice collaborators, config, logger.
 * @throws {Error} If `deps.voice` is not set, decrypt fails, or dispatch fails transiently.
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

  // A stored batch ref means a batch already exists. Do not dispatch again;
  // mark items still `resolved` as sent under that batch.
  const existingBatchId = job.items.find((i) => i.providerBatchRef)?.providerBatchRef;
  if (existingBatchId) {
    await resumeExistingBatch(job, deps, existingBatchId, base);
    return;
  }

  const content = parseVoiceContent(job.content);
  const resolvedRows = await decryptVoiceItems(job, deps, voice, content.variables);

  const { contacts, namesDefaulted } = await buildContacts(job, deps, resolvedRows, base);

  if (contacts.length === 0) {
    // No item has a phone number; all are already marked.
    deps.log.warn({ ...base, status: 'skipped', reason: 'no_contactable_items', dispatched: 0 });
    return;
  }

  const dispatch = (batch: VoiceContact[]) =>
    voice.provider.dispatch({
      agentRef: content.agent_id,
      batchName: batchNameFor(job, content.batch_name),
      contacts: batch,
      startOptions: voiceStartOptions(content),
      // Look up an existing batch only on a retry. An unknown attempt counts as the first.
      reuseExisting: (deps.attempt?.attempt ?? 1) > 1,
    });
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
    await recordNamesDefaulted(job, deps, namesDefaulted);
    await handleDispatchFailure(job, deps, sentContacts, result.error, base);
    return;
  }

  // Mark rejected items first: a retry marks every item still `resolved` as
  // sent. Then accepted items, before `setProviderResponse`: only
  // `markSubmitted` stores the batch ref that the retry guard checks.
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
