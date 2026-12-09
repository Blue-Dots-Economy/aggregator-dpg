/**
 * The shared Verify flow, in the profile-verification package.
 *
 * Used by the API (the Verify click) and the worker (bulk upload rows): read
 * the hashes from Signals, build and sign the record, attach it to the profile.
 *
 * @module @aggregator-dpg/profile-verification/verify
 */

import { createHash, randomUUID } from 'node:crypto';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import type {
  SignalStackProfileVerification,
  SignalStackVerificationSource,
  SignalStackWriterBase,
} from '@aggregator-dpg/signalstack-writer/interface';

import {
  RETRYABLE_CREDENTIAL_ERRORS,
  VERIFICATION_RECORD_TYPE,
  VERIFICATION_VOCAB,
  type AttributeHash,
  type CredentialServiceVerificationBase,
  type SignedPayload,
  type VerificationRecord,
} from './interface.js';

/** How often, and how far apart, a failed sign or attach step is tried again. */
export interface RetryPolicy {
  /** Total tries per step, at least 1. */
  attempts: number;
  /** Wait before try `n` (1-based) after the first. */
  delayMs: (attempt: number) => number;
}

/** The organisation that vouches for the profile, and who acts for it. */
export interface VerifyingCoordinator {
  /** The coordinator's Signals org id, sent as the acting organisation. */
  signalstackOrgId: string;
  /** The coordinator's aggregator-dpg organisation id; names the issuer DID. */
  orgId: string;
  /** The organisation's display name, written into the record. */
  orgName: string;
}

/** Input of {@link verifyProfile}. */
export interface VerifyProfileInput {
  itemId: string;
  coordinator: VerifyingCoordinator;
  source: SignalStackVerificationSource;
  uploadId: string | null;
  /** When set, the flow stops if the profile no longer matches what the coordinator reviewed. */
  reviewVersion?: string;
  requestId?: string;
}

/** Collaborators of {@link verifyProfile}. */
export interface VerifyProfileDeps {
  signals: SignalStackWriterBase;
  credentials: CredentialServiceVerificationBase;
  retry: RetryPolicy;
}

/**
 * What {@link verifyProfile} ended with. Each caller maps it to its own message.
 *
 * `attach_rejected` is a Signals refusal that a retry cannot change; `attach_failed` may succeed later.
 */
export type VerifyOutcome =
  | { kind: 'verified'; recordId: string; verifiedAt: string }
  | { kind: 'not_found' }
  | { kind: 'not_verifiable' }
  | { kind: 'nothing_to_check' }
  | { kind: 'missing_required'; fields: string[] }
  | { kind: 'details_changed'; changedFields: string[] }
  | { kind: 'lookup_failed'; error: BaseError }
  | { kind: 'signing_failed'; error: BaseError }
  | { kind: 'forbidden'; upstreamCode: string }
  | { kind: 'attach_rejected'; upstreamCode: string; error: BaseError }
  | { kind: 'attach_failed'; error: BaseError };

/** Signals attach codes and the outcome each one means. */
const ATTACH_REFUSALS: Partial<
  Record<string, 'not_verifiable' | 'not_found' | 'nothing_to_check' | 'forbidden'>
> = {
  VERIFICATION_NOT_ENABLED: 'not_verifiable',
  NOT_VERIFIABLE: 'not_verifiable',
  ITEM_NOT_FOUND_OR_FORBIDDEN: 'not_found',
  NOTHING_TO_CHECK: 'nothing_to_check',
  ACTING_ORG_TYPE_NOT_ALLOWED: 'forbidden',
};

/**
 * Verifies one profile in the coordinator's organisation's name.
 *
 * @returns The outcome; never throws.
 */
export async function verifyProfile(
  deps: VerifyProfileDeps,
  input: VerifyProfileInput,
): Promise<VerifyOutcome> {
  const lookup = await deps.signals.fetchDecryptedProfiles({
    actingOrgId: input.coordinator.signalstackOrgId,
    itemIds: [input.itemId],
    fields: [],
    verification: true,
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
  if (!lookup.success) return { kind: 'lookup_failed', error: lookup.error };
  const profile = lookup.value.profiles.find((p) => p.item_id === input.itemId);
  if (!profile) return { kind: 'not_found' };
  const state = profile.verification;
  if (!state || state.status === 'not_applicable') return { kind: 'not_verifiable' };
  if (state.missing_required.length > 0) {
    return { kind: 'missing_required', fields: state.missing_required };
  }
  if (state.status === 'verified' && state.fields_to_check_again.length === 0) {
    return { kind: 'nothing_to_check' };
  }
  if (!state.to_sign) return { kind: 'not_verifiable' };
  if (
    input.reviewVersion !== undefined &&
    input.reviewVersion !== reviewVersion(input.itemId, state)
  ) {
    return { kind: 'details_changed', changedFields: [] };
  }

  const did = deps.credentials.issuerDid(input.coordinator.orgId);
  if (!did.success) return { kind: 'signing_failed', error: did.error };

  const record = buildRecord({
    did: did.value,
    coordinator: input.coordinator,
    itemId: input.itemId,
    profileType: profile.item_domain,
    attributes: state.to_sign.attributes,
  });
  const signed = await withRetry(
    deps.retry,
    () => deps.credentials.signRecord(did.value, record),
    isRetryableSignError,
  );
  if (!signed.success) return { kind: 'signing_failed', error: signed.error };

  const attached = await withRetry(
    deps.retry,
    () => attach(deps, input, signed.value),
    isRetryableAttachError,
  );
  if (attached.success) {
    return {
      kind: 'verified',
      recordId: attached.value.record_id,
      verifiedAt: attached.value.verified_at,
    };
  }
  const code = upstreamCode(attached.error);
  if (code === 'DETAILS_CHANGED') {
    return { kind: 'details_changed', changedFields: changedFieldsOf(attached.error) };
  }
  if (code === undefined || isRetryableAttachError(attached.error)) {
    return { kind: 'attach_failed', error: attached.error };
  }
  const refusal = ATTACH_REFUSALS[code];
  if (refusal === 'forbidden') return { kind: 'forbidden', upstreamCode: code };
  if (refusal) return { kind: refusal };
  return { kind: 'attach_rejected', upstreamCode: code, error: attached.error };
}

/**
 * Marks exactly what a coordinator was shown: the profile, what is missing, and the current hashes.
 *
 * @returns An opaque version string; equal only when nothing reviewed has changed.
 */
export function reviewVersion(itemId: string, state: SignalStackProfileVerification): string {
  const attributes = Object.entries(state.to_sign?.attributes ?? {})
    .sort(([a], [b]) => (a < b ? -1 : 1))
    .map(([field, { hash, required }]) => [field, hash, required]);
  const canonical = JSON.stringify([itemId, [...state.missing_required].sort(), attributes]);
  return createHash('sha256').update(canonical).digest('base64url');
}

/** Inputs of {@link buildRecord}. */
interface BuildRecordInput {
  did: string;
  coordinator: VerifyingCoordinator;
  itemId: string;
  profileType: string;
  attributes: Record<string, AttributeHash>;
}

/** Builds the unsigned verification record, with a fresh id and the current time. */
export function buildRecord(input: BuildRecordInput): VerificationRecord {
  return {
    '@context': [{ '@vocab': VERIFICATION_VOCAB }],
    id: `urn:uuid:${randomUUID()}`,
    type: VERIFICATION_RECORD_TYPE,
    issuer: { id: input.did, name: input.coordinator.orgName },
    organisationId: input.coordinator.orgId,
    profileRef: input.itemId,
    profileType: input.profileType,
    attributes: input.attributes,
    issuedAt: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  };
}

function attach(deps: VerifyProfileDeps, input: VerifyProfileInput, signedRecord: SignedPayload) {
  return deps.signals.attachVerification({
    actingOrgId: input.coordinator.signalstackOrgId,
    itemId: input.itemId,
    source: input.source,
    uploadId: input.uploadId,
    signedRecord,
    ...(input.requestId ? { requestId: input.requestId } : {}),
  });
}

async function withRetry<T>(
  policy: RetryPolicy,
  run: () => Promise<Result<T, BaseError>>,
  retryable: (e: BaseError) => boolean,
): Promise<Result<T, BaseError>> {
  let result = await run();
  for (
    let attempt = 1;
    attempt < policy.attempts && !result.success && retryable(result.error);
    attempt++
  ) {
    await new Promise((resolve) => setTimeout(resolve, policy.delayMs(attempt)));
    result = await run();
  }
  return result;
}

function isRetryableSignError(e: BaseError): boolean {
  return RETRYABLE_CREDENTIAL_ERRORS.has(e.code);
}

/** Signals transport failures, 5xx and `ISSUER_UNREACHABLE` may succeed on a later try. */
function isRetryableAttachError(e: BaseError): boolean {
  const code = upstreamCode(e);
  if (code === 'ISSUER_UNREACHABLE') return true;
  if (code !== undefined) return false;
  return (
    e.code === 'SIGNALSTACK_SERVER_ERROR' ||
    e.code === 'SIGNALSTACK_TIMEOUT' ||
    e.code === 'SIGNALSTACK_TRANSPORT_FAILED'
  );
}

function upstreamCode(e: BaseError): string | undefined {
  const code = e.details?.['upstreamCode'];
  return typeof code === 'string' ? code : undefined;
}

function changedFieldsOf(e: BaseError): string[] {
  const fields = e.details?.['changedFields'];
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
}
