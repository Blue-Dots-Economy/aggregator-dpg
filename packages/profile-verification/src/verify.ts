/**
 * The shared Verify flow, in the profile-verification package.
 *
 * Used by the API (the verify save) and the worker (bulk upload rows): read
 * the field states from Signals, save the ticks, and sign a record of every
 * ticked field when the profile is Verified after the save.
 *
 * @module @aggregator-dpg/profile-verification/verify
 */

import { createHash, randomUUID } from 'node:crypto';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import type {
  SignalStackAttachVerificationInput,
  SignalStackFieldState,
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
  /** The coordinator (`users.id`); Signals records it as the verifier. */
  coordinatorId: string;
  /** The coordinator's organisation (`organisations.id`); names the issuer DID. */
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
  /** Fields to tick. With neither list, every filled field not yet ticked is ticked. */
  verify?: readonly string[];
  /** Ticked fields to untick. */
  revoke?: readonly string[];
  /** When set, the flow stops if the profile no longer matches what the coordinator reviewed. */
  reviewVersion?: string;
  /** The caller's retry key; the key sent to Signals is derived from it and the attach body. */
  idempotencyKey?: string;
  requestId?: string;
}

/** Collaborators of {@link verifyProfile}. */
export interface VerifyProfileDeps {
  /** Attaches the signed record; also reads the profile when {@link reader} is absent. */
  signals: SignalStackWriterBase;
  /** Reads the profile, for example with the signed-in user's own token. Defaults to {@link signals}. */
  reader?: SignalStackWriterBase;
  credentials: CredentialServiceVerificationBase;
  retry: RetryPolicy;
}

/** What a save stored: the status after it, and whether it signed a new record. */
export interface VerifySaved {
  kind: 'saved';
  status: 'pending' | 'verified';
  /** When this save was made. */
  savedAt: string;
  signed: boolean;
  /** When the current record was signed; `null` while Pending. */
  signedAt: string | null;
  verifiedFields: string[];
  /** Required fields that are empty, so the profile stays Pending until they are filled. */
  missingRequired: string[];
}

/**
 * What {@link verifyProfile} ended with. Each caller maps it to its own message.
 *
 * `attach_rejected` is a Signals refusal that a retry cannot change; `attach_failed` may succeed later.
 */
export type VerifyOutcome =
  | VerifySaved
  | { kind: 'not_found' }
  | { kind: 'not_verifiable' }
  | { kind: 'invalid_request'; fields: string[] }
  | { kind: 'missing_value'; fields: string[] }
  | {
      kind: 'details_changed';
      /** `review`: the profile no longer matches the reviewed version. `signals`: Signals refused the save. */
      source: 'review' | 'signals';
      changedFields: string[];
    }
  | { kind: 'lookup_failed'; error: BaseError }
  | { kind: 'signing_failed'; error: BaseError }
  | { kind: 'forbidden'; upstreamCode: string }
  | { kind: 'attach_rejected'; upstreamCode: string; error: BaseError }
  | { kind: 'attach_failed'; error: BaseError };

/** Signals attach codes and the outcome each one means. */
const ATTACH_REFUSALS: Partial<Record<string, 'not_verifiable' | 'not_found' | 'forbidden'>> = {
  VERIFICATION_NOT_ENABLED: 'not_verifiable',
  NOT_VERIFIABLE: 'not_verifiable',
  ITEM_NOT_FOUND_OR_FORBIDDEN: 'not_found',
  ACTING_ORG_TYPE_NOT_ALLOWED: 'forbidden',
};

/** Signals attach codes meaning the profile changed after it was read, so the coordinator must check it again. */
const DETAILS_CHANGED_CODES = new Set(['DETAILS_CHANGED', 'RECORD_NOT_ACTIVE']);

const RETRYABLE_ATTACH_ERRORS = new Set([
  'SIGNALSTACK_SERVER_ERROR',
  'SIGNALSTACK_TIMEOUT',
  'SIGNALSTACK_TRANSPORT_FAILED',
]);

/** The fields one save ticks and unticks, after dropping those it would not change. */
interface SavePlan {
  verify: string[];
  revoke: string[];
  verifiedAfter: string[];
  /** True when every required field is ticked after the save and the ticked fields changed or the profile is not Verified yet. */
  sign: boolean;
}

/**
 * Saves a coordinator's ticks and removed ticks on one profile, signing in the organisation's name
 * only when the profile is Verified after the save and its ticked fields changed or it was not Verified yet.
 *
 * @returns The outcome; never throws.
 */
export async function verifyProfile(
  deps: VerifyProfileDeps,
  input: VerifyProfileInput,
): Promise<VerifyOutcome> {
  const lookup = await (deps.reader ?? deps.signals).fetchDecryptedProfiles({
    actingOrgId: input.coordinator.orgId,
    coordinatorId: input.coordinator.coordinatorId,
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
  if (
    input.reviewVersion !== undefined &&
    input.reviewVersion !== reviewVersion(input.itemId, state)
  ) {
    return { kind: 'details_changed', source: 'review', changedFields: [] };
  }
  const planned = planSave(state, input);
  if (planned.kind !== 'plan') return planned;
  const plan = planned.plan;
  if (plan.verify.length === 0 && plan.revoke.length === 0 && !plan.sign) return unchanged(state);

  let signing: SignedSave | null = null;
  if (plan.sign) {
    const signed = await signSave(deps, input, profile.item_domain, state, plan);
    if (!signed.success) return { kind: 'signing_failed', error: signed.error };
    signing = signed.value;
  }

  const attachInput = attachRequest(input, state, plan, signing?.record);
  const attached = await withRetry(
    deps.retry,
    () => deps.signals.attachVerification(attachInput),
    isRetryableAttachError,
  );
  if (!attached.success) return attachFailureOutcome(attached.error);
  const result = attached.value;
  return {
    kind: 'saved',
    status: result.status,
    savedAt: result.verified_at,
    signed: result.signed,
    signedAt: result.status === 'verified' ? (signing?.issuedAt ?? state.verified_at) : null,
    verifiedFields: result.verified_fields,
    missingRequired: missingRequired(state),
  };
}

/** A record signed for a save, with when it was issued. */
interface SignedSave {
  record: SignedPayload;
  issuedAt: string;
}

/** Builds and signs the record of every detail ticked after the save. */
async function signSave(
  deps: VerifyProfileDeps,
  input: VerifyProfileInput,
  profileType: string,
  state: SignalStackProfileVerification,
  plan: SavePlan,
): Promise<Result<SignedSave, BaseError>> {
  const did = deps.credentials.issuerDid(input.coordinator.orgId);
  if (!did.success) return did;
  const record = buildRecord({
    did: did.value,
    coordinator: input.coordinator,
    itemId: input.itemId,
    profileType,
    attributes: pick(state.current, plan.verifiedAfter),
  });
  const signed = await withRetry(
    deps.retry,
    () => deps.credentials.signRecord(did.value, record),
    isRetryableSignError,
  );
  if (!signed.success) return signed;
  return ok({ record: signed.value, issuedAt: record.issuedAt });
}

/**
 * Checks the requested lists against the profile and works out what the save changes.
 *
 * @returns The plan, or why the request cannot be saved.
 */
function planSave(
  state: SignalStackProfileVerification,
  input: VerifyProfileInput,
):
  | { kind: 'plan'; plan: SavePlan }
  | { kind: 'invalid_request'; fields: string[] }
  | { kind: 'missing_value'; fields: string[] } {
  const fields = state.fields;
  const noLists = input.verify === undefined && input.revoke === undefined;
  const requestedVerify = noLists
    ? Object.keys(fields).filter((f) => isUnticked(fields[f]?.state))
    : [...new Set(input.verify ?? [])];
  const requestedRevoke = [...new Set(input.revoke ?? [])];

  const inBoth = requestedVerify.filter((f) => requestedRevoke.includes(f));
  const unknown = [...requestedVerify, ...requestedRevoke].filter((f) => !Object.hasOwn(fields, f));
  const invalid = [...new Set([...inBoth, ...unknown])].sort(byCodeUnit);
  if (invalid.length > 0) return { kind: 'invalid_request', fields: invalid };
  const empty = requestedVerify.filter((f) => !Object.hasOwn(state.current, f)).sort(byCodeUnit);
  if (empty.length > 0) return { kind: 'missing_value', fields: empty };

  const verify = requestedVerify.filter((f) => isUnticked(fields[f]?.state)).sort(byCodeUnit);
  const revoke = requestedRevoke.filter((f) => hasTick(fields[f]?.state)).sort(byCodeUnit);
  const verifiedBefore = Object.keys(fields).filter((f) => fields[f]?.state === 'verified');
  const verifiedAfter = [
    ...new Set([...verifiedBefore.filter((f) => !revoke.includes(f)), ...verify]),
  ].sort(byCodeUnit);
  const changed =
    verifiedAfter.length !== verifiedBefore.length ||
    verifiedAfter.some((f) => !verifiedBefore.includes(f));
  const allRequired = Object.entries(fields).every(
    ([f, { required }]) => !required || verifiedAfter.includes(f),
  );
  const sign = allRequired && (changed || state.status !== 'verified');
  return { kind: 'plan', plan: { verify, revoke, verifiedAfter, sign } };
}

/** A field that can take a new tick: filled and not ticked, or ticked and since edited. */
function isUnticked(state: SignalStackFieldState | undefined): boolean {
  return state === 'not_checked' || state === 'check_again';
}

/** A field with a stored tick, valid or since edited. */
function hasTick(state: SignalStackFieldState | undefined): boolean {
  return state === 'verified' || state === 'check_again';
}

/** The answer to a save that changes nothing: the profile as it stands. */
function unchanged(state: SignalStackProfileVerification): VerifySaved {
  const status = state.status === 'verified' ? 'verified' : 'pending';
  return {
    kind: 'saved',
    status,
    savedAt: new Date().toISOString(),
    signed: false,
    signedAt: status === 'verified' ? state.verified_at : null,
    verifiedFields: Object.keys(state.fields)
      .filter((f) => state.fields[f]?.state === 'verified')
      .sort(byCodeUnit),
    missingRequired: missingRequired(state),
  };
}

/** Required fields with no value, from the field states. */
export function missingRequired(state: SignalStackProfileVerification): string[] {
  return Object.entries(state.fields)
    .filter(([, f]) => f.required && f.state === 'not_added')
    .map(([name]) => name)
    .sort(byCodeUnit);
}

function pick(
  current: Record<string, AttributeHash>,
  names: readonly string[],
): Record<string, AttributeHash> {
  return Object.fromEntries(names.flatMap((f) => (current[f] ? [[f, current[f]]] : [])));
}

/** Builds the attach call; its retry key is derived from the caller's key and the body. */
function attachRequest(
  input: VerifyProfileInput,
  state: SignalStackProfileVerification,
  plan: SavePlan,
  signedRecord: SignedPayload | undefined,
): SignalStackAttachVerificationInput {
  const verify = Object.fromEntries(
    plan.verify.flatMap((f) => {
      const hash = state.current[f]?.hash;
      return hash ? [[f, hash]] : [];
    }),
  );
  const body = { verify, revoke: plan.revoke, ...(signedRecord ? { signedRecord } : {}) };
  return {
    actingOrgId: input.coordinator.orgId,
    coordinatorId: input.coordinator.coordinatorId,
    itemId: input.itemId,
    source: input.source,
    uploadId: input.uploadId,
    ...body,
    ...(input.idempotencyKey
      ? {
          idempotencyKey: createHash('sha256')
            .update(JSON.stringify([input.idempotencyKey, input.itemId, body]))
            .digest('base64url'),
        }
      : {}),
    ...(input.requestId ? { requestId: input.requestId } : {}),
  };
}

/** Maps a failed attach to its outcome, keeping Signals' refusal code. */
function attachFailureOutcome(error: BaseError): VerifyOutcome {
  const code = upstreamCode(error);
  if (code === undefined || isRetryableAttachError(error)) {
    return { kind: 'attach_failed', error };
  }
  if (DETAILS_CHANGED_CODES.has(code)) {
    return { kind: 'details_changed', source: 'signals', changedFields: changedFieldsOf(error) };
  }
  const refusal = ATTACH_REFUSALS[code];
  if (refusal === 'forbidden') return { kind: 'forbidden', upstreamCode: code };
  if (refusal) return { kind: refusal };
  return { kind: 'attach_rejected', upstreamCode: code, error };
}

/**
 * Marks exactly what a coordinator was shown: each field's state and current hash, and the status.
 *
 * @returns An opaque version string; equal only when nothing shown has changed.
 */
export function reviewVersion(itemId: string, state: SignalStackProfileVerification): string {
  const fields = Object.entries(state.fields)
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([field, { state: fieldState, required }]) => [
      field,
      fieldState,
      required,
      state.current[field]?.hash ?? null,
    ]);
  const canonical = JSON.stringify([itemId, state.status, fields]);
  return createHash('sha256').update(canonical).digest('base64url');
}

/** Orders strings by UTF-16 code unit, as the default sort does, so versions stay stable. */
function byCodeUnit(a: string, b: string): number {
  if (a < b) return -1;
  return a > b ? 1 : 0;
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

async function withRetry<T>(
  policy: RetryPolicy,
  run: () => Promise<Result<T, BaseError>>,
  retryable: (e: BaseError) => boolean,
  attempt = 1,
): Promise<Result<T, BaseError>> {
  const result = await run();
  if (result.success || attempt >= policy.attempts || !retryable(result.error)) return result;
  await new Promise((resolve) => setTimeout(resolve, policy.delayMs(attempt)));
  return withRetry(policy, run, retryable, attempt + 1);
}

function isRetryableSignError(e: BaseError): boolean {
  return RETRYABLE_CREDENTIAL_ERRORS.has(e.code);
}

/** Transport failures and any Signals 5xx, `ISSUER_UNREACHABLE` included, may succeed on retry. */
function isRetryableAttachError(e: BaseError): boolean {
  return RETRYABLE_ATTACH_ERRORS.has(e.code);
}

function upstreamCode(e: BaseError): string | undefined {
  const code = e.details?.['upstreamCode'];
  return typeof code === 'string' ? code : undefined;
}

function changedFieldsOf(e: BaseError): string[] {
  const fields = e.details?.['changedFields'];
  return Array.isArray(fields) ? fields.filter((f): f is string => typeof f === 'string') : [];
}
