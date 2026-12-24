/**
 * Bulk row processor: handles one row of a bulk upload in the worker app.
 *
 * Steps:
 *   1. Validate the row against the schema pinned on the upload.
 *   2. Normalise phone (E.164) and email (lowercase).
 *   3. Push the row to Signals, which is the store of record.
 *   3a. When the uploader confirmed verification, sign and attach the new profile.
 *   4. Commit the outcome to Redis with the atomic Lua script.
 *   5. Enqueue the finaliser when the last row is in and the reader is done.
 *
 * Outcomes:
 *   passed  = Signals accepted the push
 *   failed  = validation | normalisation | duplicate | limit_reached |
 *             system_error
 *   skipped = not produced on this path
 */

import {
  adviceForMissingContact,
  adviceForPhone,
  adviceForRejection,
  adviceForSchemaIssue,
} from './bulk-fix-advice.js';
import { describeSchemaIssue } from '@aggregator-dpg/network-config/field-errors';
import {
  participantConsentVersions,
  type ParticipantConsentVersions,
} from '@aggregator-dpg/network-config/consent-versions';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';
import { resolveActiveNetwork } from '@aggregator-dpg/network-config/paths';
import { randomUUID } from 'node:crypto';
import { eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import {
  runBulkRowCommit,
  type BulkFinaliseJob,
  type BulkRowProcessJob,
  type BulkRowVerification,
} from '@aggregator-dpg/queue';
import {
  verifyProfile,
  type RetryPolicy,
  type VerifyingCoordinator,
} from '@aggregator-dpg/profile-verification/verify';
import { getCredentialService } from '../services/credential-service.js';
import { getDb, schema } from '../db.js';
import { getSchemaLoader } from '../services/schema-loader.js';
import { getRedis } from '../services/redis.js';
import { enqueueFinalise } from '../services/bulk-queue.js';
import { normaliseEmail } from '@aggregator-dpg/shared-primitives/phone';
import { parseKnownPhone, phoneForSchema } from '../services/phone.js';
import { errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';
import { getNetworkConfig } from '../services/network-config.js';
import { bulkTokenKey } from '@aggregator-dpg/queue/job-token';
import { getJobWriter } from '../services/job-writer.js';
import { config } from '../config.js';
import { logger } from '../logger.js';
import {
  GEO_LOCATION_COLUMN,
  parseGeoLocation,
  schemaOwnsColumn,
  type ParsedGeoLocation,
} from '@aggregator-dpg/shared-primitives/bulk-columns';
import { buildSignalStackItemState } from '@aggregator-dpg/signalstack-writer/item-state';

/**
 * Returns the participant types declared by the active network.
 *
 * The network loader caches the config for the life of the worker.
 */
async function loadValidParticipantTypes(): Promise<Set<string>> {
  const cfg = await getNetworkConfig();
  return new Set(cfg.domainIds);
}

type ErrorCategory =
  | 'validation'
  | 'normalisation'
  // Set when Signals reports the person already exists.
  | 'duplicate'
  | 'limit_reached'
  | 'system_error'
  | 'not_verified';

interface RowOutcome {
  /** `skipped` is not produced on this path. */
  outcome: 'passed' | 'skipped' | 'failed';
  category: ErrorCategory | null;
  reasons: string[];
  /** What the coordinator should do, for errors.csv; defaults by category. */
  advice?: string[];
  /** Verification counter for a passed row whose upload confirmed verification. */
  verification?: BulkRowVerification;
}

const VERIFY_ROW_RETRY: RetryPolicy = {
  attempts: config.BULK_VERIFY_ATTEMPTS,
  delayMs: (attempt) => config.BULK_VERIFY_RETRY_BASE_MS * 2 ** (attempt - 1),
};

const PROGRESS_FLUSH_EVERY = 500;

export async function processBulkRow(job: BulkRowProcessJob): Promise<RowOutcome> {
  const log = logger.child({
    operation: 'bulkRowProcess',
    upload_id: job.uploadId,
    row_index: job.rowIndex,
  });

  // The job carries the schema ref and participant type set by the file
  // processor. Replays are absorbed by the Lua commit script and jobId dedup.
  const validTypes = await loadValidParticipantTypes();
  if (!validTypes.has(job.participantType)) {
    return await commit(
      job,
      {
        outcome: 'failed',
        category: 'system_error',
        reasons: [`invalid participant_type: ${job.participantType}`],
      },
      log,
    );
  }

  // Identity field names come from the network config.
  const networkCfg = await getNetworkConfig();
  const domainCfg = networkCfg.domains[job.participantType];
  if (!domainCfg) {
    return await commit(
      job,
      {
        outcome: 'failed',
        category: 'system_error',
        reasons: [`unknown domain '${job.participantType}' for network ${networkCfg.network.id}`],
      },
      log,
    );
  }

  // 1a. Check the phone; it is written back in the schema's form once the schema loads.
  const phoneSourceKey = domainCfg.identity.phone;
  const { phone: phoneNormalised, failure: phoneFailure } = checkRowPhone(
    job.payload,
    phoneSourceKey,
  );
  if (phoneFailure) return await commit(job, phoneFailure, log);

  // 1. Schema validation. Load the schema too, so array cells can be split
  // before Ajv runs; Ajv does not split delimited strings.
  const ref = { id: job.schemaId, version: job.schemaVersion };
  const loader = getSchemaLoader();
  const [validatorResult, schemaResult] = await Promise.all([
    loader.getValidator(ref),
    loader.getSchema(ref),
  ]);
  if (!validatorResult.success) {
    return await commit(
      job,
      {
        outcome: 'failed',
        category: 'system_error',
        reasons: [`schema_load_failed: ${validatorResult.error.code}`],
      },
      log,
    );
  }
  // The schema is needed too: the phone is written back in the form its pattern takes.
  if (!schemaResult.success) {
    return await commit(
      job,
      {
        outcome: 'failed',
        category: 'system_error',
        reasons: [`schema_load_failed: ${schemaResult.error.code}`],
      },
      log,
    );
  }
  // 1a, continued. A spaced or dashed phone would fail the pattern, and networks that
  // store bare digits need the number without its code.
  if (phoneNormalised) {
    job.payload[phoneSourceKey] = phoneForSchema(
      phoneNormalised,
      schemaResult.value,
      phoneSourceKey,
    );
  }
  // 1b. Remove the well-known geo column before Ajv runs. It is not a schema
  // property, so it would fail `additionalProperties: false` and would leak
  // into `item_state`. If the schema declares the column itself, leave it.
  const schemaOwnsGeo = schemaOwnsColumn(schemaResult.value, GEO_LOCATION_COLUMN);
  const geoRaw = schemaOwnsGeo ? undefined : job.payload[GEO_LOCATION_COLUMN];
  if (!schemaOwnsGeo) delete job.payload[GEO_LOCATION_COLUMN];
  const geo = parseGeoLocation(geoRaw);
  if (geo.status === 'invalid') {
    // Not a row failure: Signals geocodes the address instead, and failing
    // would force a re-upload for a cell Signals does not need.
    // The raw cell is not logged because coordinates are PII.
    log.warn({
      status: 'skipped',
      sub: 'geo_location.ignored',
      reason: geo.reason,
    });
  }

  preprocessArrayCells(
    job.payload,
    schemaResult.value,
    networkCfg.aggregator.network.csv_array_delimiter,
  );
  // Drop empty cells so Ajv does not fail type/enum/length checks on
  // fields the operator left blank. Signals accepts partial item_state.
  stripAllEmptyCells(job.payload);

  // Missing required fields do not fail the row; Signals stores it as a
  // draft. Type, format, pattern and enum errors do fail the row, since
  // Signals would reject them too.
  const validate = validatorResult.value;
  if (!validate(job.payload)) {
    const rowSchema = schemaResult.value;
    const issues = blockingIssues(validate.errors ?? []);
    if (issues.length > 0) {
      const delimiter = (await getNetworkConfig()).aggregator.network.csv_array_delimiter;
      // Reason and advice come from the same described issue, so they name the same column.
      const described = issues.map((e) => ({ e, d: describeSchemaIssue(e, rowSchema) }));
      return await commit(
        job,
        {
          outcome: 'failed',
          category: 'validation',
          reasons: described.map(({ e, d }) => reasonLine(e, d)),
          advice: described.map(({ e, d }) =>
            adviceForSchemaIssue(e, d.field.split('.')[0] ?? '', rowSchema, delimiter),
          ),
        },
        log,
      );
    }
  }

  // 2. Normalisation. Use a new UUID when the row has no `participant_id`.
  // It is the name fallback sent to Signals.
  const rawParticipantId = String(job.payload['participant_id'] ?? '').trim();
  const participantId = rawParticipantId.length > 0 ? rawParticipantId : randomUUID();

  const emailSourceKey = domainCfg.identity.email;
  // Some domains have no email field.
  const emailNormalised = normaliseEmail(
    emailSourceKey ? (stringCell(job.payload, emailSourceKey) ?? null) : null,
  );
  // Signals needs a phone or an email to identify the person; the row's data is at fault.
  if (!phoneNormalised && !emailNormalised) {
    return await commit(
      job,
      {
        outcome: 'failed',
        category: 'validation',
        reasons: [`${phoneSourceKey}: is required`],
        advice: [adviceForMissingContact(phoneSourceKey, emailSourceKey)],
      },
      log,
    );
  }

  // 3. Push to Signals. Its response decides the row outcome. There is no
  // local duplicate check.
  let outcome: RowOutcome;
  const push = await pushToSignalStack(
    job,
    participantId,
    phoneNormalised,
    emailNormalised,
    log,
    geo.status === 'ok' ? geo.value : null,
  );
  if (push.success) {
    outcome = job.verificationConfirmed
      ? await verifyRow(job, push, log)
      : { outcome: 'passed', category: null, reasons: [] };
  } else {
    // Data rejections are row errors; platform faults are `system_error`.
    const category = categoriseSignalsRejection(push);
    outcome = {
      outcome: 'failed',
      category,
      reasons: signalsRejectionReasons(push, category),
      advice: adviceForRejection(category, push.upstreamCode, push.signalsFields),
    };
  }

  return await commit(job, outcome, log);
}

/**
 * Commits the row outcome to Redis, bumps the heartbeat, and enqueues the finaliser when done.
 */
async function commit(
  job: BulkRowProcessJob,
  outcome: RowOutcome,
  log: typeof logger,
): Promise<RowOutcome> {
  // The finaliser rebuilds the raw row from `bu:{id}:lines` by row_index.
  const errorPayload =
    outcome.outcome === 'failed' || outcome.reasons.length > 0
      ? JSON.stringify({
          row_index: job.rowIndex,
          reasons: outcome.reasons,
          error_category: outcome.category,
          advice:
            outcome.advice ?? adviceForRejection(outcome.category ?? '', undefined, undefined),
        })
      : '';

  const result = await runBulkRowCommit(
    getRedis(),
    job.uploadId,
    job.rowIndex,
    outcome.outcome,
    errorPayload,
    config.BULK_UPLOAD_REDIS_TTL_SECONDS,
    outcome.verification ?? null,
  );

  if (result.wasNew === 0) {
    // Replay: the row was already committed.
    log.info({ status: 'replay', outcome: outcome.outcome });
    return outcome;
  }

  // Bump last_progress_at every PROGRESS_FLUSH_EVERY rows so the watchdog can
  // detect stalled jobs. Counters live in Redis only.
  if (result.processed % PROGRESS_FLUSH_EVERY === 0 || result.processed === result.total) {
    await bumpHeartbeat(job.uploadId).catch((err) => {
      log.warn({
        status: 'warn',
        sub: 'heartbeat',
        error: errorMessage(err),
        error_type: errorType(err),
      });
    });
  }

  if (result.total > 0 && result.processed === result.total && result.readerDone === 1) {
    await enqueueFinalise({ uploadId: job.uploadId } satisfies BulkFinaliseJob);
  }

  log.info({
    status: 'success',
    outcome: outcome.outcome,
    category: outcome.category,
    verification: outcome.verification ?? null,
    processed: result.processed,
    total: result.total,
    reader_done: result.readerDone,
  });
  return outcome;
}

/**
 * Result of pushing one row to Signals.
 */
type SignalStackPushResult =
  | {
      success: true;
      /** The new profile, or `null` when Signals push is disabled. */
      itemId: string | null;
      /** Who signs a verification of the row: the uploading coordinator and its organisation. */
      signer: VerifyingCoordinator | null;
    }
  | {
      success: false;
      code: string;
      message: string;
      /**
       * Signals' own error sentence, without the prefixes in `message`.
       * Present only when Signals returned a JSON error body.
       */
      signalsMessage?: string;
      /** Signals' own error code (e.g. `INVALID_ITEM_STATE`), when it sent one. */
      upstreamCode?: string;
      /** Signals' per-field messages (`fields` on INVALID_ITEM_STATE), when it sent them. */
      signalsFields?: Record<string, string>;
    };

/**
 * Maps Signals error codes caused by row data to a row error category.
 *
 * Codes not listed here are treated as `system_error`.
 */
const SIGNALS_REJECTION_CATEGORY: Readonly<Record<string, ErrorCategory>> = {
  INVALID_ITEM_STATE: 'validation',
  FST_ERR_VALIDATION: 'validation',
  MISSING_IDENTIFIER: 'validation',
  AGE_REQUIRED: 'validation',
  USER_LEVEL_INCOMPLETE: 'validation',
  CONSENT_DECLINED: 'validation',
  // Signals already holds an under-18 age for this person. Minors onboard
  // through the portal, so the operator removes the row.
  U18_NOT_ALLOWED: 'validation',
  LOCATION_OUTSIDE_COUNTRY: 'validation',
  // A new person's phone that is not a mobile in PHONE_COUNTRIES.
  INVALID_PHONE: 'validation',
  // The person already exists in another domain or with a clashing identity.
  DOMAIN_LOCKED: 'duplicate',
  USER_ALREADY_EXISTS: 'duplicate',
  IDENTITY_CONFLICT: 'duplicate',
  PROFILE_LIMIT_REACHED: 'limit_reached',
};

/**
 * Returns the error category for a failed push.
 *
 * Uses Signals' error code when present, else the writer's own code.
 */
function categoriseSignalsRejection(
  push: Extract<SignalStackPushResult, { success: false }>,
): ErrorCategory {
  const byUpstream =
    push.upstreamCode && Object.hasOwn(SIGNALS_REJECTION_CATEGORY, push.upstreamCode)
      ? SIGNALS_REJECTION_CATEGORY[push.upstreamCode]
      : undefined;
  if (byUpstream) return byUpstream;
  if (push.code === 'SIGNALSTACK_PROFILE_LIMIT_REACHED') return 'limit_reached';
  if (push.code === 'SIGNALSTACK_LOCATION_OUTSIDE_COUNTRY') return 'validation';
  return 'system_error';
}

/**
 * Builds the errors.csv reasons for a failed push.
 *
 * Row errors give one `field: message` line per field, or Signals' message.
 * System errors keep the code and the full upstream text.
 */
function signalsRejectionReasons(
  push: Extract<SignalStackPushResult, { success: false }>,
  category: ErrorCategory,
): string[] {
  if (category === 'system_error') return [`signalstack [${push.code}]: ${push.message}`];
  if (push.signalsFields) {
    const lines = Object.entries(push.signalsFields).map(([field, msg]) => `${field}: ${msg}`);
    if (lines.length > 0) return lines;
  }
  return [push.signalsMessage ?? push.message];
}

/**
 * Derives the participant's age and consent record from a bulk row.
 *
 * Reads `year_of_birth` or `age`. A minor (age 18 or under) gets neither age
 * nor consent, and accepts terms in the Signals app. An adult gets the accept
 * record only when the network presumes consent; otherwise `compliance` is omitted.
 */
function deriveAgeAndConsent(
  payload: Record<string, unknown>,
  presumeConsent: boolean,
): {
  ageNum: number | undefined;
  compliance: Array<{ key: string; value: boolean }> | undefined;
} {
  const coerceNum = (v: unknown): number | undefined => {
    if (typeof v === 'number') return v;
    if (typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))) {
      return Number(v);
    }
    return undefined;
  };
  const yearOfBirth = coerceNum(payload['year_of_birth']);
  const derivedAge =
    yearOfBirth !== undefined
      ? new Date().getUTCFullYear() - yearOfBirth
      : coerceNum(payload['age']);
  const rowIsMinor = derivedAge !== undefined && derivedAge <= 18;
  const ageNum = rowIsMinor ? undefined : derivedAge;
  const compliance =
    presumeConsent && !rowIsMinor
      ? [
          { key: 'user_terms', value: true },
          { key: 'user_privacy', value: true },
          { key: 'profile_creation', value: true },
        ]
      : undefined;
  return { ageNum, compliance };
}

/**
 * Consent versions for a row whose job was queued before the API carried them:
 * the versions current now, from the worker's participant consent document.
 */
function rowTimeConsentVersions(cfg: ResolvedNetworkConfig): ParticipantConsentVersions {
  return participantConsentVersions(cfg.participantConsent, resolveActiveNetwork().brand ?? null);
}

/**
 * Signals' per-field messages. Entries whose message is not a string are
 * dropped, as the writer does; an empty result is treated as absent.
 */
const SignalsFieldsSchema = z.record(z.string(), z.unknown()).transform((fields) => {
  const out: Record<string, string> = {};
  for (const [field, msg] of Object.entries(fields)) {
    if (typeof msg === 'string') out[field] = msg;
  }
  return Object.keys(out).length > 0 ? out : undefined;
});

/**
 * The Signals details the writer attaches to a failed onboard.
 *
 * Each field is dropped on its own when it has the wrong shape, so one bad
 * field does not hide the others.
 */
const SignalsFailureDetailsSchema = z.object({
  signalsMessage: z.string().optional().catch(undefined),
  upstreamCode: z.string().optional().catch(undefined),
  signalsFields: SignalsFieldsSchema.optional().catch(undefined),
});

/**
 * Maps a failed signalstack onboard into the row's push result.
 *
 * Keeps Signals' message, error code and per-field messages when present.
 *
 * @param error - The writer's failure, with optional Signals details.
 * @returns A failed {@link SignalStackPushResult}.
 */
function onboardFailure(error: {
  code: string;
  message: string;
  details?: unknown;
}): SignalStackPushResult {
  const parsed = SignalsFailureDetailsSchema.safeParse(error.details);
  const { signalsMessage, upstreamCode, signalsFields } = parsed.success ? parsed.data : {};
  return {
    success: false,
    code: error.code,
    message: error.message,
    ...(signalsMessage ? { signalsMessage } : {}),
    ...(upstreamCode ? { upstreamCode } : {}),
    ...(signalsFields ? { signalsFields } : {}),
  };
}

export async function pushToSignalStack(
  job: BulkRowProcessJob,
  participantId: string,
  phone: string | null,
  email: string | null,
  log: typeof logger,
  /**
   * Point from the row's `geo_location` cell, or null when absent or invalid.
   * When set, Signals stores it and skips geocoding.
   */
  geoLocation: ParsedGeoLocation | null = null,
): Promise<SignalStackPushResult> {
  // The uploading coordinator's token when the api stored it, else the service token.
  const resolved = await getJobWriter(bulkTokenKey(job.uploadId));
  if (!resolved.success) {
    log.error({ status: 'failure', sub: 'jobToken.get', code: resolved.error.code });
    return { success: false, code: resolved.error.code, message: resolved.error.message };
  }
  // Signals push is disabled in this env; count the row as passed.
  if (!resolved.value) return { success: true, itemId: null, signer: null };
  const ss = resolved.value.writer;

  // The worker has no JWT, so read the aggregator's Signals org id and its organisation from the DB.
  const { userId } = job;
  const orgIdRow = await getDb()
    .select({
      signalstackOrgId: schema.users.signalstackOrgId,
      orgId: schema.users.orgId,
      orgName: schema.organisations.name,
    })
    .from(schema.users)
    .leftJoin(schema.organisations, eq(schema.organisations.id, schema.users.orgId))
    .where(eq(schema.users.id, userId))
    .limit(1);
  const signalstackOrgId = orgIdRow[0]?.signalstackOrgId ?? null;
  if (!signalstackOrgId) {
    log.error({
      status: 'failure',
      sub: 'signalstack.push',
      code: 'SIGNALSTACK_ORG_NOT_REGISTERED',
      aggregator_id: userId,
    });
    return {
      success: false,
      code: 'SIGNALSTACK_ORG_NOT_REGISTERED',
      message:
        'aggregator has no signalstack_org_id on file; ask the aggregator owner to sign into the portal once so the backfill records it',
    };
  }

  // Identity fields and item_type come from the network config.
  const networkCfg = await getNetworkConfig();
  const domainCfg = networkCfg.domains[job.participantType];
  if (!domainCfg) {
    log.error({
      status: 'failure',
      sub: 'signalstack.push',
      code: 'UNKNOWN_DOMAIN',
      domain: job.participantType,
      network_id: networkCfg.network.id,
    });
    return {
      success: false,
      code: 'UNKNOWN_DOMAIN',
      message: `domain '${job.participantType}' not declared in network ${networkCfg.network.id}`,
    };
  }
  const nameSourceKey = domainCfg.identity.name;
  const name = stringCell(job.payload, nameSourceKey) ?? participantId;
  const pushPhone = phone;
  // The bulk CSV has no per-row consent column. Consent is sent only via
  // `compliance`, which Signals treats as accept-only: a `false` value is
  // rejected with CONSENT_DECLINED.
  const presumeConsent = networkCfg.aggregator.onboarding.presume_consent;

  // Age and consent match the public link flow. Signals rejects consent
  // without an age on guardian-gated domains (AGE_REQUIRED) and rejects
  // minors server-to-server (U18_NOT_ALLOWED).
  const { ageNum, compliance } = deriveAgeAndConsent(job.payload, presumeConsent);
  const result = await ss.onboard({
    actingOrgId: signalstackOrgId,
    // One key per row, so a retried row returns the first result.
    idempotencyKey: `bulk-row:${job.uploadId}:${job.rowIndex}`,
    name,
    ...(pushPhone ? { phoneNumber: pushPhone } : {}),
    ...(email ? { email } : {}),
    ...(ageNum !== undefined ? { age: ageNum } : {}),
    ...(compliance
      ? { compliance, consentVersions: job.consentVersions ?? rowTimeConsentVersions(networkCfg) }
      : {}),
    channel: 'bulk',
    source_id: job.uploadId,
    network: config.SIGNALSTACK_ITEM_NETWORK,
    domain: job.participantType,
    item_type: domainCfg.itemType,
    // Omitted rather than sent as `[]` when there is no point.
    ...(geoLocation ? { item_locations: [geoLocation] } : {}),
    // Profile cells pass through as-is. Signals stores partial items as drafts.
    profile: buildSignalStackItemState(job.payload, pushPhone, domainCfg.identity.phone),
  });
  if (!result.success) {
    log.error({
      status: 'failure',
      sub: 'signalstack.push',
      error: result.error.message,
      code: result.error.code,
    });
    return onboardFailure(result.error);
  }
  log.info({
    status: 'success',
    sub: 'signalstack.push',
    user_id: result.value.user_id,
    profile_item_id: result.value.profile_item_id,
    onboarded_at: result.value.onboarded_at,
  });
  const org = orgIdRow[0];
  return {
    success: true,
    itemId: result.value.profile_item_id || null,
    signer:
      org?.orgId && org.orgName
        ? { signalstackOrgId, orgId: org.orgId, orgName: org.orgName }
        : null,
  };
}

/**
 * Ticks every filled detail of a passed row's new profile in the uploading coordinator's organisation's name.
 *
 * The profile is signed only when every required detail is filled; otherwise it keeps its ticks and stays Pending.
 * The row stays passed whatever happens; a row that is not Verified gets an errors.csv note.
 */
async function verifyRow(
  job: BulkRowProcessJob,
  push: Extract<SignalStackPushResult, { success: true }>,
  log: typeof logger,
): Promise<RowOutcome> {
  const resolved = await getJobWriter(bulkTokenKey(job.uploadId));
  if (!resolved.success) {
    // The coordinator's token could not be read: record it, never pass silently.
    log.error({
      status: 'failure',
      sub: 'verification',
      reason: 'job_token_unavailable',
      code: resolved.error.code,
    });
    return notRecorded(
      `the uploading coordinator's sign-in could not be used: ${resolved.error.code}`,
    );
  }
  const signals = resolved.value?.writer ?? null;
  const credentials = getCredentialService();
  if (!signals || !credentials || !push.itemId || !push.signer) {
    log.warn({
      status: 'skipped',
      sub: 'verification',
      reason: 'verification_unavailable',
      has_item: push.itemId !== null,
      has_signer: push.signer !== null,
      has_credential_service: credentials !== null,
    });
    return notRecorded('verification is not set up on this portal');
  }
  const outcome = await verifyProfile(
    { signals, credentials, retry: VERIFY_ROW_RETRY },
    {
      itemId: push.itemId,
      coordinator: push.signer,
      source: 'bulk_upload',
      uploadId: job.uploadId,
    },
  );
  switch (outcome.kind) {
    case 'saved':
      if (outcome.status === 'verified') {
        log.info({ status: 'success', sub: 'verification', outcome: 'verified' });
        return { outcome: 'passed', category: null, reasons: [], verification: 'verified' };
      }
      log.info({
        status: 'skipped',
        sub: 'verification',
        outcome: 'stays_pending',
        missing_required: outcome.missingRequired,
      });
      return {
        outcome: 'passed',
        category: 'not_verified',
        reasons: [
          outcome.missingRequired.length > 0
            ? `Filled details verified; profile stays Pending: required fields empty: ${outcome.missingRequired.join(', ')}`
            : 'Filled details verified; profile stays Pending',
        ],
        advice: [
          'Fill in the empty fields for this person, then verify them from the participant list.',
        ],
        verification: 'not_verified_missing_fields',
      };
    case 'not_found':
    case 'not_verifiable':
    case 'invalid_request':
    case 'missing_value':
    case 'details_changed':
      log.warn({ status: 'skipped', sub: 'verification', outcome: outcome.kind });
      return notRecorded(
        outcome.kind === 'details_changed'
          ? 'the profile changed while it was being verified'
          : 'the profile cannot be verified yet',
      );
    case 'forbidden':
    case 'attach_rejected':
      log.error({
        status: 'failure',
        sub: 'verification',
        outcome: outcome.kind,
        upstream_code: outcome.upstreamCode,
      });
      return notRecorded('the profile could not be marked verified');
    case 'lookup_failed':
    case 'signing_failed':
    case 'attach_failed':
      log.error({
        status: 'failure',
        sub: 'verification',
        outcome: outcome.kind,
        code: outcome.error.code,
        upstream_code: outcome.error.details?.['upstreamCode'] ?? null,
        error: outcome.error.message,
      });
      return notRecorded('the verification service was unavailable');
  }
}

/** A passed row whose verification could not be recorded, with a plain-words cause for errors.csv. */
function notRecorded(cause: string): RowOutcome {
  return {
    outcome: 'passed',
    category: 'not_verified',
    reasons: [`Verification not recorded (${cause})`],
    advice: ['Verify the profile from the participant list.'],
    verification: 'verification_not_recorded',
  };
}

/**
 * Splits string cells of array-typed schema properties into trimmed arrays.
 *
 * Mutates `payload` in place. Empty parts are dropped; non-string values are left as-is.
 */
function preprocessArrayCells(
  payload: Record<string, unknown>,
  jsonSchema: Record<string, unknown>,
  delimiter: string,
): void {
  const props = jsonSchema['properties'];
  if (!isRecord(props)) return;
  for (const [field, def] of Object.entries(props)) {
    if (!isRecord(def) || def['type'] !== 'array') continue;
    const cell = payload[field];
    if (typeof cell !== 'string') continue;
    payload[field] = cell
      .split(delimiter)
      .map((s) => s.trim())
      .filter((s) => s.length > 0);
  }
}

/** Minimal structural shape of an Ajv validation error (subset we read). */
export interface SchemaValidationError {
  keyword?: string;
  instancePath?: string;
  schemaPath?: string;
  params?: Record<string, unknown>;
  message?: string;
}

/** Errors that fail a row: a top-level missing field only makes a draft. */
function blockingIssues(errors: readonly SchemaValidationError[]): SchemaValidationError[] {
  return errors.filter(
    (e) => e.keyword !== 'if' && (e.keyword !== 'required' || isConditionalRequired(e)),
  );
}

/** A `required` error raised inside a conditional branch (`if` … `then`). */
function isConditionalRequired(e: SchemaValidationError): boolean {
  return e.keyword === 'required' && (e.schemaPath ?? '').includes('/then/');
}

/**
 * Returns the Ajv errors that should fail a bulk row, as readable reasons.
 *
 * Top-level `required` errors are dropped, since Signals stores partial items
 * as drafts. `required` errors inside an `if`/`then` branch are kept, because
 * Signals rejects those rows. The summary `if` error is dropped. All other
 * errors are kept.
 *
 * @param errors - Ajv `validate.errors` (or `[]`).
 * @param schema - The schema the row was validated against, for URL-field
 *   wording; optional.
 * @returns One reason string per blocking error; empty when the only failures
 *   were missing top-level required fields.
 */
export function blockingValidationReasons(
  errors: readonly SchemaValidationError[],
  schema?: unknown,
): string[] {
  return blockingIssues(errors).map((e) => reasonLine(e, describeSchemaIssue(e, schema)));
}

/**
 * One errors.csv reason in Signals' `field: message` shape (#904); a failed
 * pattern reads "Please enter a valid web address.", never the regex.
 */
function reasonLine(e: SchemaValidationError, d: { field: string; message: string }): string {
  return `${d.field || e.schemaPath || 'row'}: ${d.message}`;
}

/**
 * Removes empty cells (blank strings, empty arrays, null, undefined) from a row.
 *
 * Lets partial rows pass Ajv without failing checks on blank cells.
 *
 * @param payload - The row payload; mutated in place.
 */
export function stripAllEmptyCells(payload: Record<string, unknown>): void {
  for (const [field, value] of Object.entries(payload)) {
    if (value === null || value === undefined) {
      delete payload[field];
      continue;
    }
    if (typeof value === 'string' && value.trim() === '') {
      delete payload[field];
      continue;
    }
    if (Array.isArray(value) && value.length === 0) {
      delete payload[field];
      continue;
    }
  }
}

/**
 * Updates `last_progress_at` so the watchdog can detect stalled uploads.
 */
async function bumpHeartbeat(uploadId: string): Promise<void> {
  await getDb()
    .update(schema.bulkUploads)
    .set({
      lastProgressAt: new Date(),
      updatedAt: sql`NOW()`,
    })
    .where(eq(schema.bulkUploads.id, uploadId));
}

/**
 * Returns a row cell when it holds a string.
 *
 * @returns The cell value, or `undefined` when it is missing or not a string.
 */
function stringCell(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key];
  return typeof value === 'string' ? value : undefined;
}

/**
 * Checks a row's phone cell.
 *
 * @returns The phone in E.164 form (null for a blank cell), or the failed outcome to commit.
 */
function checkRowPhone(
  payload: Record<string, unknown>,
  key: string,
): { phone: string | null; failure: RowOutcome | null } {
  const raw = stringCell(payload, key)?.trim();
  if (!raw) return { phone: null, failure: null };
  const phone = parseKnownPhone(raw);
  if (phone.ok) return { phone: phone.value, failure: null };
  return {
    phone: null,
    failure: {
      outcome: 'failed',
      category: 'normalisation',
      reasons: [`phone: ${phone.error.message}`],
      advice: [adviceForPhone(key)],
    },
  };
}

/** True for a plain JSON object (not null, not an array). */
function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}
