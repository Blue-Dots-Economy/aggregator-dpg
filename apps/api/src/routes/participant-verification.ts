/**
 * Profile verification endpoints of the aggregator API (`@aggregator-dpg/api`).
 *
 *   GET  /v1/participants/:itemId/verification  the verify screen
 *   POST /v1/participants/:itemId/verify        the verify save (ticks and removed ticks)
 *
 * Both act only on the signed-in coordinator's own participants.
 */

import { createHash } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  VerificationScreenSchema,
  VerifySaveResponseSchema,
  type VerifySaveResponse,
} from '@aggregator-dpg/shared-primitives/profile-verification';
import {
  missingRequired,
  reviewVersion,
  verifyProfile,
  type RetryPolicy,
  type VerifyOutcome,
  type VerifyingCoordinator,
} from '@aggregator-dpg/profile-verification/verify';
import type {
  SignalStackProfileVerification,
  SignalStackWriterBase,
} from '@aggregator-dpg/signalstack-writer/interface';
import { config } from '../config.js';
import { errorResponses } from '../errors/openapi.js';
import { httpError } from '../errors/http-error.js';
import type { AuthContext } from '../services/auth/access-token.js';
import { getRequestSignalStackWriter, getSignalStackWriter } from '../services/signalstack.js';
import { getCredentialService } from '../services/credential-service.js';
import { getIdempotencyStore } from '../services/idempotency-store/index.js';
import type { IdempotencyEntryKey } from '../services/idempotency-store/interface.js';
import { getUserStore } from '../services/user-store/index.js';
import { getOrganisationStore } from '../services/organisation-store/index.js';
import { requireCoordinatorAuth } from './coordinator-auth-shared.js';

const VERIFY_RETRY: RetryPolicy = {
  attempts: config.VERIFY_ATTEMPTS,
  delayMs: () => config.VERIFY_RETRY_DELAY_MS,
};

const ParamsSchema = z.object({
  itemId: z.string().min(1).max(128).describe('Signals profile item id.'),
});

/** A verification detail's field name, as the verify screen lists it. */
const FieldNameSchema = z.string().min(1).max(128);

const VerifyBodySchema = z.object({
  verify: z
    .array(FieldNameSchema)
    .max(100)
    .optional()
    .describe(
      'Details newly ticked in this save. With neither list, every filled detail not yet ticked is ticked.',
    ),
  revoke: z
    .array(FieldNameSchema)
    .max(100)
    .optional()
    .describe('Ticked details unticked in this save. A detail with no tick is ignored.'),
  review_version: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .meta({ deprecated: true })
    .describe('Deprecated: send the ETag of the verification screen as If-Match instead.'),
});

/** Headers of the verify request: the screen's strong ETag and the retry key. */
const VerifyHeadersSchema = z.looseObject({
  'if-match': z
    .string()
    .optional()
    .describe('Strong ETag from GET …/verification; the profile must still match it.'),
  'idempotency-key': z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('One per save; send the same key on a retry to get the first answer back.'),
});

/** Namespace of the verify save's retry keys. */
const VERIFY_IDEMPOTENCY_NAMESPACE = 'participant-verify';

/** A strong entity tag: a quoted opaque string (RFC 9110 section 8.8.3). */
const STRONG_ETAG = /^"([^"]*)"$/;

/**
 * Reads the version the coordinator reviewed from If-Match, else the deprecated body field.
 *
 * @returns The version and whether it came from If-Match.
 * @throws {HttpError} PRECONDITION_REQUIRED when neither names one version.
 */
function reviewedVersion(
  ifMatch: string | undefined,
  bodyVersion: string | undefined,
): { version: string; fromHeader: boolean } {
  if (ifMatch !== undefined) {
    const tag = STRONG_ETAG.exec(ifMatch.trim())?.[1];
    if (tag) return { version: tag, fromHeader: true };
    throw httpError('PRECONDITION_REQUIRED');
  }
  if (bodyVersion !== undefined) return { version: bodyVersion, fromHeader: false };
  throw httpError('PRECONDITION_REQUIRED');
}

export function registerParticipantVerificationRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get(
    '/v1/participants/:itemId/verification',
    {
      config: { rbac: { capability: 'profiles.verify' } },
      schema: {
        tags: ['participants'],
        summary: 'Verification screen of one participant profile',
        description:
          "Returns the verification details' values, each detail's state (verified, check_again, not_checked, not_added), how many required details are ticked, and when the current record was signed. The ETag header (also in the deprecated review_version field) covers each shown detail's value and state and the profile's status; send it back as If-Match with the save. Only the coordinator who onboarded the profile can read it.",
        security: [{ bearerAuth: [] }],
        params: ParamsSchema,
        response: {
          200: VerificationScreenSchema,
          ...errorResponses(401, 403, 404, 500, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const { itemId } = req.params;
      const log = req.log.child({ operation: 'participantVerification.read', item_id: itemId });
      const start = Date.now();
      const reader = requireSignals(log, req);
      const signalstackOrgId = await coordinatorSignalstackOrgId(auth, log);

      const lookup = await reader.fetchDecryptedProfiles({
        actingOrgId: signalstackOrgId,
        itemIds: [itemId],
        verification: true,
        requestId: req.id,
      });
      if (!lookup.success) {
        log.error({ status: 'failure', code: lookup.error.code, error: lookup.error.message });
        throw httpError('VERIFICATION_UNAVAILABLE', {
          fields: { reason: 'lookup_failed' },
          cause: lookup.error,
        });
      }
      const profile = lookup.value.profiles.find((p) => p.item_id === itemId);
      const state = profile?.verification;
      if (!profile || !state) {
        log.warn({ status: 'skipped', reason: 'not_found' });
        throw httpError('NOT_FOUND', { detail: 'Profile not found.' });
      }

      const verifiedByName = state.verified_by ? await verifierName(state.verified_by, log) : null;
      const version = reviewVersion(itemId, state);
      reply.header('etag', `"${version}"`);
      log.info({ status: 'success', latency_ms: Date.now() - start, verification: state.status });
      return reply.send({
        item_id: itemId,
        values: verificationValues(profile.item_state, [...state.required, ...state.optional]),
        status: state.status,
        required: state.required,
        optional: state.optional,
        verified_by: state.verified_by,
        verified_by_name: verifiedByName,
        verified_at: state.verified_at,
        review_version: version,
        ...screenFields(state),
      });
    },
  );

  app.post(
    '/v1/participants/:itemId/verify',
    {
      config: { rbac: { capability: 'profiles.verify' } },
      schema: {
        tags: ['participants'],
        summary: 'Save ticks on one participant profile',
        description:
          "Saves the details the coordinator ticked and unticked. When every required detail is ticked after the save and either the ticked details changed or the profile is not Verified yet, a record of every ticked detail is signed in the coordinator's organisation's name; otherwise nothing is signed and the profile stays or goes back to Pending. Needs If-Match with the screen's ETag (428 without one); stops with 412 PRECONDITION_FAILED (409 DETAILS_CHANGED for the deprecated review_version field) when the profile no longer matches it, and with 409 DETAILS_CHANGED when the participant changed a detail during the save, so a coordinator never ticks values they did not see. A retry with the same Idempotency-Key and body gets the first answer; another body answers 422, and a retry while the first is running answers 409.",
        security: [{ bearerAuth: [] }],
        params: ParamsSchema,
        headers: VerifyHeadersSchema,
        body: VerifyBodySchema,
        response: {
          200: VerifySaveResponseSchema,
          ...errorResponses(400, 401, 403, 404, 409, 412, 422, 428, 500, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const { itemId } = req.params;
      const log = req.log.child({ operation: 'participantVerification.verify', item_id: itemId });
      const start = Date.now();
      const signals = requireSignals(log);
      const reader = requireSignals(log, req);
      const credentials = getCredentialService();
      if (!credentials) {
        log.error({ status: 'failure', reason: 'credential_service_not_configured' });
        throw httpError('VERIFICATION_UNAVAILABLE', {
          fields: { reason: 'credential_service_not_configured' },
        });
      }
      const coordinator = await verifyingCoordinator(auth, log);
      const { verify, revoke } = req.body;
      const retryKey = req.headers['idempotency-key'];
      const entry: IdempotencyEntryKey | null = retryKey
        ? {
            namespace: VERIFY_IDEMPOTENCY_NAMESPACE,
            scope: auth.userId,
            key: retryKey,
            bodyHash: bodyHash(
              itemId,
              req.headers['if-match'] ?? req.body.review_version ?? null,
              verify,
              revoke,
            ),
          }
        : null;
      const claim = entry ? await beginRetryKey(entry, log) : null;
      if (claim?.kind === 'replay') return reply.send(claim.response);
      const token = claim?.kind === 'started' ? claim.token : null;

      try {
        const reviewed = reviewedVersion(req.headers['if-match'], req.body.review_version);
        const outcome = await verifyProfile(
          { signals, reader, credentials, retry: VERIFY_RETRY },
          {
            itemId,
            coordinator,
            source: 'individual',
            uploadId: null,
            ...(verify ? { verify } : {}),
            ...(revoke ? { revoke } : {}),
            reviewVersion: reviewed.version,
            ...(retryKey ? { idempotencyKey: retryKey } : {}),
            requestId: req.id,
          },
        );
        const response = answerOutcome(outcome, {
          log,
          latencyMs: Date.now() - start,
          orgId: coordinator.orgId,
          fromHeader: reviewed.fromHeader,
        });
        if (entry) await completeRetryKey(entry, response, log);
        return reply.send(response);
      } catch (e) {
        if (entry && token) await releaseRetryKey(entry, token, log);
        throw e;
      }
    },
  );
}

/** What {@link answerOutcome} needs besides the outcome. */
interface AnswerContext {
  log: FastifyBaseLogger;
  latencyMs: number;
  orgId: string;
  fromHeader: boolean;
}

/**
 * Turns a save's outcome into the response, logging it.
 *
 * @throws {HttpError} For every outcome but a stored save.
 */
function answerOutcome(outcome: VerifyOutcome, ctx: AnswerContext): VerifySaveResponse {
  const { log, latencyMs: latency_ms } = ctx;
  if (outcome.kind === 'signing_failed' && outcome.error.code === 'SIGNER_NOT_FOUND') {
    log.error({
      status: 'failure',
      latency_ms,
      reason: 'issuer_not_registered',
      org_id: ctx.orgId,
      error: outcome.error.message,
    });
    throw httpError('ISSUER_NOT_REGISTERED', { cause: outcome.error });
  }
  switch (outcome.kind) {
    case 'saved':
      log.info({
        status: 'success',
        latency_ms,
        verification: outcome.status,
        signed: outcome.signed,
      });
      return {
        status: outcome.status,
        verified_at: outcome.savedAt,
        signed: outcome.signed,
        signed_at: outcome.signedAt,
        verified_fields: outcome.verifiedFields,
      };
    case 'not_found':
      log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
      throw httpError('NOT_FOUND', { detail: 'Profile not found.' });
    case 'not_verifiable':
      log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
      throw httpError('NOT_VERIFIABLE');
    case 'invalid_request':
      log.warn({ status: 'skipped', latency_ms, reason: outcome.kind, fields: outcome.fields });
      throw httpError('INVALID_VERIFY_REQUEST', { fields: { fields: outcome.fields } });
    case 'missing_value':
      log.warn({ status: 'skipped', latency_ms, reason: outcome.kind, fields: outcome.fields });
      throw httpError('MISSING_VALUE', { fields: { missing_value: outcome.fields } });
    case 'details_changed':
      log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
      throw httpError(
        outcome.source === 'review' && ctx.fromHeader ? 'PRECONDITION_FAILED' : 'DETAILS_CHANGED',
        { fields: { changed_fields: outcome.changedFields } },
      );
    case 'forbidden':
      log.warn({
        status: 'skipped',
        latency_ms,
        reason: outcome.kind,
        upstream_code: outcome.upstreamCode,
      });
      throw httpError('FORBIDDEN', { detail: 'Your organisation cannot verify profiles.' });
    case 'attach_rejected':
      log.error({
        status: 'failure',
        latency_ms,
        reason: outcome.kind,
        upstream_code: outcome.upstreamCode,
        error: outcome.error.message,
      });
      throw httpError('VERIFICATION_UNAVAILABLE', {
        fields: { reason: outcome.kind },
        cause: outcome.error,
      });
    case 'lookup_failed':
    case 'signing_failed':
    case 'attach_failed':
      log.error({
        status: 'failure',
        latency_ms,
        reason: outcome.kind,
        code: outcome.error.code,
        upstream_code: outcome.error.details?.['upstreamCode'] ?? null,
        error: outcome.error.message,
      });
      throw httpError('VERIFICATION_UNAVAILABLE', {
        fields: { reason: outcome.kind },
        cause: outcome.error,
      });
  }
}

/** Hashes what makes two saves the same request: the profile, the reviewed version and both lists. */
function bodyHash(
  itemId: string,
  version: string | null,
  verify: readonly string[] | undefined,
  revoke: readonly string[] | undefined,
): string {
  const sorted = (list: readonly string[] | undefined) =>
    list ? [...list].sort((a, b) => a.localeCompare(b)) : null;
  return createHash('sha256')
    .update(JSON.stringify([itemId, version, sorted(verify), sorted(revoke)]))
    .digest('base64url');
}

/**
 * Claims a retry key, or returns the first answer when the key already finished.
 *
 * A store failure is logged and the save goes ahead (`null`): it re-reads the profile, so a repeat ticks nothing twice.
 *
 * @throws {HttpError} IDEMPOTENCY_KEY_REUSED (422) or REQUEST_IN_PROGRESS (409).
 */
async function beginRetryKey(
  entry: IdempotencyEntryKey,
  log: FastifyBaseLogger,
): Promise<
  { kind: 'started'; token: string } | { kind: 'replay'; response: VerifySaveResponse } | null
> {
  const begun = await getIdempotencyStore().begin(entry);
  if (!begun.success) {
    log.warn({ status: 'failure', sub: 'idempotency.begin', code: begun.error.code });
    return null;
  }
  switch (begun.value.kind) {
    case 'started':
      return { kind: 'started', token: begun.value.token };
    case 'reused':
      log.warn({ status: 'skipped', reason: 'idempotency_key_reused' });
      throw httpError('IDEMPOTENCY_KEY_REUSED');
    case 'running':
      log.warn({ status: 'skipped', reason: 'request_in_progress' });
      throw httpError('REQUEST_IN_PROGRESS');
    case 'replay': {
      const replay = VerifySaveResponseSchema.safeParse(begun.value.response);
      if (replay.success) {
        log.info({ status: 'success', reason: 'idempotent_replay' });
        return { kind: 'replay', response: replay.data };
      }
      log.warn({ status: 'failure', sub: 'idempotency.replay', reason: 'unreadable_response' });
      return null;
    }
  }
}

/** Stores the answer for retries; a failure is logged, as the save itself succeeded. */
async function completeRetryKey(
  entry: IdempotencyEntryKey,
  response: VerifySaveResponse,
  log: FastifyBaseLogger,
): Promise<void> {
  const done = await getIdempotencyStore().complete(entry, response);
  if (!done.success) {
    log.warn({ status: 'failure', sub: 'idempotency.complete', code: done.error.code });
  }
}

/** Frees the retry key of a failed save, so the retry runs again. */
async function releaseRetryKey(
  entry: IdempotencyEntryKey,
  token: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const released = await getIdempotencyStore().release(entry, token);
  if (!released.success) {
    log.warn({ status: 'failure', sub: 'idempotency.release', code: released.error.code });
  }
}

/** The verify screen's per-detail block, its counts, and the deprecated v1 lists rebuilt from it. */
function screenFields(state: SignalStackProfileVerification) {
  const entries = Object.entries(state.fields);
  const names = (keep: (f: { state: string; required: boolean }) => boolean) =>
    entries.filter(([, f]) => keep(f)).map(([name]) => name);
  return {
    fields: state.fields,
    needs_review: state.needs_review,
    required_verified: names((f) => f.required && f.state === 'verified').length,
    required_total: names((f) => f.required).length,
    signed_at: state.status === 'verified' ? state.verified_at : null,
    missing_required: missingRequired(state),
    changed_fields: names((f) => f.required && f.state === 'check_again'),
    fields_to_check_again: names(
      (f) =>
        (!f.required && f.state === 'check_again') ||
        (state.status === 'verified' && f.state === 'not_checked'),
    ),
  };
}

/**
 * Returns the Signals writer, or answers 500 when this environment has none.
 *
 * With `req`, the writer sends that request's own bearer token (profile reads);
 * without it, the service credential (the verification attach).
 */
function requireSignals(log: FastifyBaseLogger, req?: FastifyRequest): SignalStackWriterBase {
  const signals = req ? getRequestSignalStackWriter(req) : getSignalStackWriter();
  if (signals) return signals;
  log.warn({ status: 'failure', sub: 'signalstack.disabled' });
  throw httpError('INTERNAL', { detail: 'Signalstack is not configured for this environment.' });
}

/**
 * Resolves the coordinator's Signals org id from the token, else the stored row.
 *
 * @throws DB_UNAVAILABLE if the store read fails.
 * @throws SIGNALSTACK_ORG_NOT_REGISTERED if no Signals org id is on file.
 */
async function coordinatorSignalstackOrgId(
  auth: AuthContext,
  log: FastifyBaseLogger,
): Promise<string> {
  if (auth.signalstackOrgId) return auth.signalstackOrgId;
  return (await coordinatorRow(auth, log)).signalstackOrgId;
}

/**
 * Resolves who signs: the coordinator's Signals org id and its organisation.
 *
 * @throws DB_UNAVAILABLE if a store read fails.
 * @throws SIGNALSTACK_ORG_NOT_REGISTERED if no Signals org id is on file.
 * @throws NOT_VERIFIABLE if the coordinator has no organisation.
 */
async function verifyingCoordinator(
  auth: AuthContext,
  log: FastifyBaseLogger,
): Promise<VerifyingCoordinator> {
  const row = await coordinatorRow(auth, log);
  if (!row.parentOrgId) {
    log.warn({ status: 'failure', reason: 'coordinator_without_org' });
    throw httpError('NOT_VERIFIABLE');
  }
  const org = await getOrganisationStore().findById(row.parentOrgId);
  if (!org.ok) {
    log.error({ status: 'failure', sub: 'orgStore.findById', code: org.error.code });
    throw httpError('DB_UNAVAILABLE', { fields: { sub_operation: 'orgStore.findById' } });
  }
  if (!org.value) {
    log.warn({ status: 'failure', reason: 'coordinator_org_missing' });
    throw httpError('NOT_VERIFIABLE');
  }
  return {
    signalstackOrgId: auth.signalstackOrgId ?? row.signalstackOrgId,
    orgId: org.value.id,
    orgName: org.value.displayName,
  };
}

/** Reads the coordinator row and requires a Signals org id on it. */
async function coordinatorRow(
  auth: AuthContext,
  log: FastifyBaseLogger,
): Promise<{ signalstackOrgId: string; parentOrgId: string | null }> {
  const row = await getUserStore().findById(auth.userId);
  if (!row.ok) {
    log.error({ status: 'failure', sub: 'userStore.findById', code: row.error.code });
    throw httpError('DB_UNAVAILABLE', { fields: { sub_operation: 'userStore.findById' } });
  }
  const signalstackOrgId = auth.signalstackOrgId ?? row.value?.signalstackOrgId ?? null;
  if (!row.value || !signalstackOrgId) {
    log.warn({ status: 'failure', sub: 'signalstack.org_not_registered' });
    throw httpError('SIGNALSTACK_ORG_NOT_REGISTERED', { fields: { aggregator_id: auth.userId } });
  }
  return { signalstackOrgId, parentOrgId: row.value.parentOrgId };
}

/** Keeps only the verification fields, so the screen never carries other profile details. */
function verificationValues(
  itemState: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  return Object.fromEntries(
    fields.filter((f) => Object.hasOwn(itemState, f)).map((f) => [f, itemState[f]]),
  );
}

/** Looks up the verifier's name; a failed read leaves it out rather than failing the screen. */
async function verifierName(
  signalstackOrgId: string,
  log: FastifyBaseLogger,
): Promise<string | null> {
  const names = await getUserStore().namesBySignalstackOrgId([signalstackOrgId]);
  if (names.ok) return names.value[signalstackOrgId] ?? null;
  log.warn({ status: 'failure', sub: 'userStore.namesBySignalstackOrgId', code: names.error.code });
  return null;
}
