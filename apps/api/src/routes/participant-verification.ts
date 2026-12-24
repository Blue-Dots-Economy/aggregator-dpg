/**
 * Profile verification endpoints of the aggregator API (`@aggregator-dpg/api`).
 *
 *   GET  /v1/participants/:itemId/verification  the verify screen
 *   POST /v1/participants/:itemId/verify        the Verify click
 *
 * Both act only on the signed-in coordinator's own participants.
 */

import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { VerificationScreenSchema } from '@aggregator-dpg/shared-primitives/profile-verification';
import {
  reviewVersion,
  verifyProfile,
  type RetryPolicy,
  type VerifyingCoordinator,
} from '@aggregator-dpg/profile-verification/verify';
import type { SignalStackWriterBase } from '@aggregator-dpg/signalstack-writer/interface';
import { config } from '../config.js';
import { errorResponses } from '../errors/openapi.js';
import { httpError } from '../errors/http-error.js';
import type { AuthContext } from '../services/auth/access-token.js';
import { getRequestSignalStackWriter, getSignalStackWriter } from '../services/signalstack.js';
import { getCredentialService } from '../services/credential-service.js';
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

const VerifyBodySchema = z.object({
  review_version: z
    .string()
    .min(1)
    .max(128)
    .optional()
    .meta({ deprecated: true })
    .describe('Deprecated: send the ETag of the verification screen as If-Match instead.'),
});

/** Optional If-Match header of the verify request: the screen's strong ETag. */
const VerifyHeadersSchema = z.looseObject({
  'if-match': z
    .string()
    .optional()
    .describe('Strong ETag from GET …/verification; the profile must still match it.'),
});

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

const VerifyResponseSchema = z.object({
  status: z.literal('verified'),
  verified_at: z.string(),
});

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
          "Returns the verification fields' values, the required and optional lists, what is missing or changed, and who verified and when. The ETag header (also in the deprecated review_version field) is the version to send back as If-Match with the Verify click. Only the coordinator who onboarded the profile can read it.",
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
      const version = state.to_sign ? reviewVersion(itemId, state) : null;
      if (version) reply.header('etag', `"${version}"`);
      log.info({ status: 'success', latency_ms: Date.now() - start, verification: state.status });
      return reply.send({
        item_id: itemId,
        values: verificationValues(profile.item_state, [...state.required, ...state.optional]),
        status: state.status,
        required: state.required,
        optional: state.optional,
        missing_required: state.missing_required,
        changed_fields: state.changed_fields,
        fields_to_check_again: state.fields_to_check_again,
        verified_by: state.verified_by,
        verified_by_name: verifiedByName,
        verified_at: state.verified_at,
        review_version: version,
      });
    },
  );

  app.post(
    '/v1/participants/:itemId/verify',
    {
      config: { rbac: { capability: 'profiles.verify' } },
      schema: {
        tags: ['participants'],
        summary: 'Verify one participant profile',
        description:
          "Signs the profile as checked by the coordinator's organisation and records it in Signals. Needs If-Match with the screen's ETag (428 without one); stops with 412 PRECONDITION_FAILED (409 DETAILS_CHANGED for the deprecated review_version field) when the profile no longer matches it, so a coordinator never verifies values they did not see.",
        security: [{ bearerAuth: [] }],
        params: ParamsSchema,
        headers: VerifyHeadersSchema,
        body: VerifyBodySchema,
        response: {
          200: VerifyResponseSchema,
          ...errorResponses(400, 401, 403, 404, 409, 412, 422, 428, 500, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const { itemId } = req.params;
      const reviewed = reviewedVersion(req.headers['if-match'], req.body.review_version);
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

      const outcome = await verifyProfile(
        { signals, reader, credentials, retry: VERIFY_RETRY },
        {
          itemId,
          coordinator,
          source: 'individual',
          uploadId: null,
          reviewVersion: reviewed.version,
          requestId: req.id,
        },
      );
      const latency_ms = Date.now() - start;

      if (outcome.kind === 'signing_failed' && outcome.error.code === 'SIGNER_NOT_FOUND') {
        log.error({
          status: 'failure',
          latency_ms,
          reason: 'issuer_not_registered',
          org_id: coordinator.orgId,
          error: outcome.error.message,
        });
        throw httpError('ISSUER_NOT_REGISTERED', { cause: outcome.error });
      }
      switch (outcome.kind) {
        case 'verified':
          log.info({ status: 'success', latency_ms, record_id: outcome.recordId });
          return reply.send({ status: 'verified', verified_at: outcome.verifiedAt });
        case 'not_found':
          log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
          throw httpError('NOT_FOUND', { detail: 'Profile not found.' });
        case 'not_verifiable':
          log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
          throw httpError('NOT_VERIFIABLE');
        case 'nothing_to_check':
          log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
          throw httpError('NOTHING_TO_CHECK');
        case 'missing_required':
          log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
          throw httpError('MISSING_REQUIRED', { fields: { missing_required: outcome.fields } });
        case 'details_changed':
          log.warn({ status: 'skipped', latency_ms, reason: outcome.kind });
          throw httpError(reviewed.fromHeader ? 'PRECONDITION_FAILED' : 'DETAILS_CHANGED', {
            fields: { changed_fields: outcome.changedFields },
          });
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
    },
  );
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
