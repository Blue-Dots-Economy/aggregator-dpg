/**
 * SignalStack writer contract for the signalstack-writer package.
 *
 * Every aggregator path that writes a participant, profile, or aggregator org
 * to signalstack goes through this contract.
 *
 * Every method returns Result<T, BaseError> and never throws.
 */

import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

/**
 * Channel that produced a participant onboard call.
 *   - `bulk` — CSV upload; `source_id` is the `bulk_uploads.id` row.
 *   - `link` — registration link submission; `source_id` is the
 *      `registration_links.id` row.
 */
export type SignalStackOnboardChannel = 'bulk' | 'link';

/**
 * One profile row from signalstack's `items` table, as returned by the
 * dashboard read endpoints.
 */
export interface SignalStackProfile {
  item_id: string;
  item_network: string;
  item_domain: string;
  item_type: string;
  item_state: Record<string, unknown>;
  item_latitude: number | null;
  item_longitude: number | null;
  created_at: string;
  updated_at: string;
  /**
   * Lifecycle status of the item. Older signalstack versions omit it; treat
   * an absent value as `'live'`.
   */
  lifecycle_status?: 'draft' | 'live' | 'paused';
}

/** One consent point the participant accepted. */
export interface ComplianceEntry {
  /** Consent point key: `user_terms`, `user_privacy` or `profile_creation`. */
  key: string;
  /** Accept-only: `false` makes the writer refuse with `SIGNALSTACK_CONSENT_DECLINED`. */
  value: boolean;
}

/**
 * The consent document versions the participant was shown, sent with each
 * accepted consent point. Signals refuses a version that is not current.
 *
 * Read from the participant consent document (`documents.<kind>.current_version`).
 * A version is absent when the document does not define it.
 */
export interface SignalStackConsentVersions {
  /** Terms version, sent with `user_terms`. */
  terms?: number | undefined;
  /** Privacy notice version, sent with `user_privacy`. */
  privacy?: number | undefined;
  /** Profile-creation statement version, sent with `profile_creation`. */
  profile_creation?: number | undefined;
  /** Brand whose consent text was shown; sent on the profile consent when set. */
  brand?: string | undefined;
}

/**
 * Input for one participant onboard: `POST /api/v1/accounts`, then the profile
 * through `POST /api/v1/items` (or `PATCH /api/v1/items/{id}` for a bulk row
 * whose account already holds the profile).
 *
 * `actingOrgId` is sent as the `x-acting-org-id` header. It is the
 * aggregator's own signalstack org id (`users.signalstack_org_id`),
 * not the platform-wide acting org id used by aggregator upsert.
 */
export interface SignalStackOnboardParticipantInput {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  /** Signalstack organisation id the participant is being linked under. */
  actingOrgId: string;
  /** Display name of the participant; falls back to participant UUID upstream. */
  name: string;
  /** Phone number (E.164). At least one of phoneNumber / email is required. */
  phoneNumber?: string;
  /** Email address. At least one of phoneNumber / email is required. */
  email?: string;
  /**
   * @deprecated Signals ignores this. Consent is recorded only via
   * {@link SignalStackOnboardParticipantInput.compliance}. Never sent.
   */
  terms_accepted?: boolean;
  /** @deprecated See {@link SignalStackOnboardParticipantInput.terms_accepted}. */
  privacy_accepted?: boolean;
  /**
   * Consent points the participant accepted. `user_terms` and `user_privacy`
   * go on the account and must be sent together; `profile_creation` goes on
   * the profile. On a guardian-gated domain the account consents need
   * {@link age}. Absent or empty means no consent is recorded.
   */
  compliance?: ComplianceEntry[];
  /**
   * Versions of the consent text the participant was shown. Each accepted
   * point in {@link compliance} needs its version here, or the writer refuses
   * with `SIGNALSTACK_CONSENT_VERSION_MISSING` without calling Signals.
   */
  consentVersions?: SignalStackConsentVersions;
  /**
   * Stable key for this submission (a bulk row or a link submission), sent as
   * `Idempotency-Key` so a retried call does not create a second account or
   * profile. Printable ASCII, at most 200 characters.
   */
  idempotencyKey: string;
  /**
   * Participant age. Required by Signals when recording `user_terms`/
   * `user_privacy` on a guardian-gated domain.
   */
  age?: number;
  /** Channel that produced the call: bulk upload or link submission. */
  channel: SignalStackOnboardChannel;
  /**
   * Originating row id: `bulk_uploads.id` for `bulk`, `registration_links.id`
   * for `link`. Signalstack stores it for audit and dedupe.
   */
  source_id: string;
  /** Network the row is stored under, e.g. `blue_dot`. */
  network: string;
  /** Participant domain, e.g. `seeker` or `provider`. */
  domain: string;
  /** Schema version tag, e.g. `profile_1.0` (seeker) or `job_posting_1.0` (provider). */
  item_type: string;
  /** The participant's profile fields, stored as item_state. */
  profile: Record<string, unknown>;
  /**
   * Coordinates the caller already resolved, e.g. from address autocomplete.
   *
   * Omit or pass an empty array to let signalstack geocode the address in
   * `profile`. A non-empty array is stored as-is. Signalstack jitters the
   * point of a `private` location field, so an exact coordinate here is not
   * stored exactly.
   *
   * `lat`/`lng` must be numbers; signalstack rejects strings. `label` allows
   * `undefined` explicitly so Zod `.optional()` output fits under
   * `exactOptionalPropertyTypes`.
   */
  item_locations?: Array<{ lat: number; lng: number; label?: string | undefined }>;
  /**
   * Selects what signals creates:
   *   - `'with_item'` (default) — user plus profile item; signals marks the
   *     item draft or live based on completeness.
   *   - `'account_only'` — user row only; no item_state is sent.
   */
  submit_mode?: 'with_item' | 'account_only';
}

/**
 * Result of an onboard.
 *
 * Holds the account id, the profile id and the profile's last write time. Use
 * `fetchDecryptedProfiles` to read the full row.
 */
export interface SignalStackOnboardParticipantResult {
  /** The Signals account id. */
  user_id: string;
  /** The profile id; empty for `account_only`. */
  profile_item_id: string;
  /** The profile's `updated_at`; empty for `account_only`. */
  onboarded_at: string;
  /**
   * True when a link submission finds that the account already holds this
   * network and domain profile under this aggregator. Nothing is written;
   * `profile_item_id` is the held profile. Callers treat this as `skipped`.
   */
  already_registered?: boolean;
  /** Present only when a profile was written or found (`submit_mode === 'with_item'`). */
  lifecycle_status?: 'draft' | 'live' | 'paused';
}

/**
 * Input for the admin aggregator upsert call.
 *
 * `external_id` is the coordinator's `users.id` and is the dedupe key. Repeating the
 * call with the same `external_id` returns the existing row, so it is safe
 * to retry.
 */
export interface SignalStackUpsertAggregatorInput {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  external_id: string;
  name: string;
  slug: string;
  /**
   * Signalstack domain ids this aggregator org serves (`seeker`, `provider`, …).
   * The dashboard returns `NO_DOMAINS_CONFIGURED` when this is empty. Pass
   * the network domains the coordinator serves.
   */
  domains?: string[];
  metadata?: Record<string, unknown>;
}

/**
 * The signalstack `aggregators` row returned by the upsert call.
 *
 * `org_id` is the signalstack organisation id. The API stores it on the
 * Keycloak user as `signalstack_org_id`, and it appears as a token claim of
 * the same name.
 */
export interface SignalStackAggregator {
  org_id: string;
  external_id: string;
  name: string;
  slug: string;
  metadata?: Record<string, unknown>;
}

/**
 * Query parameters for the aggregator dashboard read.
 *
 * `actingOrgId` is sent as the `x-acting-org-id` header. `status` is
 * forwarded as-is; signalstack defines the allowed values. `domain` is not
 * sent; signalstack scopes by aggregator only.
 */
export interface SignalStackDashboardQuery {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  actingOrgId: string;
  page?: number;
  limit?: number;
  status?: string;
  domain?: string;
  /**
   * Lifecycle statuses to include (`draft` | `live` | `paused` | `retired`),
   * sent as a comma-separated `?lifecycle=` filter. Absent uses the Signals
   * default.
   */
  lifecycle?: readonly string[];
  /** When true, sends `?refresh=true` so signalstack skips its cache. Off by default. */
  refresh?: boolean;
  /** Verification tab, sent as `?verification=`. Absent means `all`. */
  verification?: SignalStackVerificationTab;
  /** First joining day (`YYYY-MM-DD`, India time, inclusive), sent as `?joined_on_from=`. */
  joinedOnFrom?: string;
  /** Last joining day (`YYYY-MM-DD`, India time, inclusive), sent as `?joined_on_to=`. */
  joinedOnTo?: string;
  /** How the participants joined, sent as a comma-separated `?onboarded_via=`. */
  onboardedVia?: readonly SignalStackOnboardedVia[];
}

/** How a participant joined: a bulk upload, a registration link, or self sign-up. */
export type SignalStackOnboardedVia = 'bulk' | 'link' | 'self';

/** Verification tabs of the dashboard list. */
export type SignalStackVerificationTab = 'all' | 'needs_review' | 'verified';

/**
 * Participant and action counts for one domain.
 *
 * Signalstack may omit zero-count buckets in the partial maps; treat missing
 * keys as 0. `mode_wise_counts` has one key per `onboarded_via` value.
 */
export interface SignalStackDashboardRollup {
  total_items: number;
  complete_profiles: number;
  has_applications: number;
  by_status: Partial<Record<'new' | 'active' | 'at_risk' | 'inactive', number>>;
  /** Actions this domain's profiles initiated, by action state. */
  by_initiated_action_status: Partial<Record<'create' | 'accept' | 'reject' | 'cancel', number>>;
  /** Actions this domain's profiles received, by action state. */
  by_received_action_status: Partial<Record<'create' | 'accept' | 'reject' | 'cancel', number>>;
  /** Distinct users (one user may own many profiles). */
  total_users: number;
  avg_items_per_user: number;
  avg_actions_per_user: number;
  mode_wise_counts: Record<string, number>;
}

/** Rollup and paginated items for one domain of the dashboard response. */
export interface SignalStackDashboardDomainSlice {
  rollup: SignalStackDashboardRollup;
  /**
   * One row per profile. Signalstack owns the row shape. Known keys include
   * profile_item_id, user_id, name, item_network, item_type, onboarded_via,
   * profile_status, profile_completion_pct, profile_created_at,
   * profile_last_updated_at, age_days, initiated, received,
   * last_initiated_at, last_received_at, actionable_tags. `initiated` /
   * `received` are full `{create,accept,reject,cancel}` count maps;
   * `last_initiated_at` / `last_received_at` only hold buckets that occurred.
   */
  items: Array<Record<string, unknown>>;
  total_matching: number;
  next_cursor: string | null;
}

/**
 * Cache metadata for the rollup. `refreshed` is true when signalstack just
 * recomputed, false when it came from cache within `ttl_seconds`.
 * `last_computed_at` is null when signalstack has not computed the rollup yet.
 */
export interface SignalStackDashboardMetadata {
  last_computed_at: string | null;
  ttl_seconds: number;
  refreshed: boolean;
}

/**
 * Response from `GET /api/v1/aggregator/dashboard`.
 *
 * Holds every served domain (seeker, provider, …) keyed by domain id.
 */
export interface SignalStackDashboardPage {
  by_domain: Record<string, SignalStackDashboardDomainSlice>;
  metadata: SignalStackDashboardMetadata;
}

/**
 * Query parameters for the dashboard CSV export.
 *
 * `actingOrgId` works as in the dashboard read. `status` is the only filter
 * signalstack accepts; `domain` is not sent.
 */
export interface SignalStackDashboardExportQuery {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  actingOrgId: string;
  status?: string;
  domain?: string;
  /** When true, signalstack skips its cache and recomputes. */
  refresh?: boolean;
}

/**
 * Result of the dashboard CSV export.
 *
 * `csv` is the raw `text/csv; charset=utf-8` body from signalstack, returned
 * unchanged. `filename` is a default built from the status filter and date;
 * the route may override it.
 */
export interface SignalStackDashboardExport {
  csv: string;
  filename: string;
}

/**
 * Input for a decrypted profile read, `GET /api/v1/items?item_id=…&reveal=…`.
 *
 * `actingOrgId` is the aggregator's signalstack org id, sent as the
 * `x-acting-org-id` header. Signals returns only profiles in this
 * aggregator's custody.
 */
export interface SignalStackFetchDecryptedProfilesQuery {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  actingOrgId: string;
  itemIds: string[];
  /**
   * `item_state` keys to keep. `[]` returns an empty `item_state`; omit for
   * the full `item_state`. Applied by the writer after the read.
   */
  fields?: string[];
  /**
   * Contact fields to resolve with provenance. `true` means all three; an
   * array selects a subset. When set, each row has a `contact` block.
   */
  contact?: boolean | SignalStackContactCanonical[];
  /** When true, each row carries a `verification` block, and `item_state` holds only the verification fields unless `fields` is set. */
  verification?: boolean;
}

/** One field's keyed hash, and whether it is required for verification. */
export interface SignalStackAttributeHash {
  hash: string;
  required: boolean;
}

/**
 * One verification field's state on a profile.
 *
 * `verified`: ticked and unchanged. `check_again`: ticked, then edited by the participant.
 * `not_checked`: filled, never ticked. `not_added`: empty, never ticked.
 */
export type SignalStackFieldState = 'verified' | 'check_again' | 'not_checked' | 'not_added';

/** One shown verification field: its state and whether it is required. */
export interface SignalStackFieldVerification {
  state: SignalStackFieldState;
  required: boolean;
}

/** A profile's verification state, returned by decrypt when `verification: true` is sent. */
export interface SignalStackProfileVerification {
  status: 'pending' | 'verified' | 'not_applicable';
  required: string[];
  optional: string[];
  missing_required: string[];
  changed_fields: string[];
  fields_to_check_again: string[];
  /** Who made the current signed record; `null` while Pending. */
  verified_by: string | null;
  /** When the current record was signed; `null` while Pending. */
  verified_at: string | null;
  /** Deprecated: hashes of the current values; `null` when a required field is missing. */
  to_sign: { attributes: Record<string, SignalStackAttributeHash> } | null;
  /** Each shown verification field's state; fields hidden by `x-show-if` are left out. */
  fields: Record<string, SignalStackFieldVerification>;
  /** Hashes of every filled verification field's current value. Never sent to a browser. */
  current: Record<string, SignalStackAttributeHash>;
  /** True when a filled field is not ticked, or a ticked one was edited. */
  needs_review: boolean;
}

/** Canonical contact fields resolved by Signals decrypt. */
export type SignalStackContactCanonical = 'name' | 'email' | 'phone';

/**
 * One contact value with its source: `item` (the profile), `user` (the
 * account), or `null` (found in neither; `value` is then `null`).
 */
export interface SignalStackContactValue {
  value: string | null;
  source: 'item' | 'user' | null;
}

/**
 * One decrypted profile row. `item_state` is the cleartext profile; it is
 * empty when `fields: []` was requested. item_private_state is never
 * returned. `contact` is present only when requested.
 */
export interface SignalStackDecryptedProfileRow {
  item_id: string;
  item_network: string;
  item_domain: string;
  item_type: string;
  item_state: Record<string, unknown>;
  contact?:
    Partial<Record<SignalStackContactCanonical, SignalStackContactValue | undefined>> | undefined;
  /** Present only when `verification: true` was sent. */
  verification?: SignalStackProfileVerification | undefined;
  /** The profile's verification status, as lists and search read it. */
  verification_status: 'pending' | 'verified';
  /** Fields ticked and unchanged since. */
  verified_fields: string[];
  /** When the current record was signed; `null` while Pending. */
  signed_at: string | null;
  created_at: string;
  updated_at: string;
}

/**
 * Result of a decrypted-profile fetch. `skipped` holds requested item_ids
 * that were not returned (not found, or not onboarded by the acting org).
 * profiles.length + skipped.length equals the number of distinct requested ids.
 */
export interface SignalStackDecryptedProfiles {
  profiles: SignalStackDecryptedProfileRow[];
  skipped: string[];
}

/** How a verification was made: the Verify click, or a bulk upload row. */
export type SignalStackVerificationSource = 'individual' | 'bulk_upload';

/** Input for `POST /api/v1/aggregator/item/verification/attach`. */
export interface SignalStackAttachVerificationInput {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  /** The coordinator's signalstack org id, sent as `x-acting-org-id`; Signals records it as `verified_by`. */
  actingOrgId: string;
  itemId: string;
  source: SignalStackVerificationSource;
  /** The bulk upload id when `source` is `bulk_upload`, else `null`. */
  uploadId: string | null;
  /** Fields ticked in this save, each with the hash of the value the coordinator saw. */
  verify?: Record<string, string>;
  /** Ticked fields unticked in this save. */
  revoke?: string[];
  /** The record exactly as the credential service returned it; sent only when this save signs. */
  signedRecord?: Record<string, unknown>;
  /** Sent as the `Idempotency-Key` header, so a retried call is answered with the first response. */
  idempotencyKey?: string;
}

/** Response from the verification attach call. */
export interface SignalStackAttachVerificationResult {
  /** The signed record's id once signed, otherwise the verification row's id. */
  record_id: string;
  item_id: string;
  status: 'pending' | 'verified';
  verified_at: string;
  verified_by: string;
  /** Deprecated: always `null`. */
  superseded_record_id: string | null;
  /** Whether this save stored a new signed record. */
  signed: boolean;
  /** Fields ticked after this save. */
  verified_fields: string[];
  /** The verification row's version after this save. */
  version: number;
}

/**
 * Input for the read-only identity probe, `POST /api/v1/accounts/search`.
 *
 * The probe never writes. Signals matches by phoneNumber, else by email (at
 * least one required). `actingOrgId` is sent as the `x-acting-org-id` header
 * so only profiles in this aggregator's custody are returned. `network` and
 * `domain` select the profile for the probed domain.
 */
export interface SignalStackProbeUserInput {
  /** Correlation id (the x-request-id header) forwarded to Signals for tracing. */
  requestId?: string;
  /** Signalstack organisation id the probe is performed under. */
  actingOrgId: string;
  /** Email address. At least one of email / phoneNumber is required. */
  email?: string;
  /** Phone number (E.164). At least one of email / phoneNumber is required. */
  phoneNumber?: string;
  /** Network for the primary item, e.g. `blue_dot`. Required. */
  network: string;
  /** Domain for the primary item, e.g. `seeker`. Required. */
  domain: string;
}

/**
 * Response from {@link SignalStackWriterBase.probeUser}.
 *
 *   - `user_exists: false` — new identity.
 *   - `user_exists: true`, `lifecycle_summary != null` — the account holds a
 *     draft, live, or paused profile in the probed domain under this aggregator.
 *   - `user_exists: true`, `lifecycle_summary == null` — the account holds no
 *     resumable profile in the probed domain under this aggregator, so this
 *     aggregator may create one.
 *
 * The probe is only a UX hint; the `onboard` response decides the real outcome.
 */
export type SignalStackProbeUserResult = {
  user_exists: boolean;
  lifecycle_summary: {
    primary_item: {
      item_id: string;
      lifecycle_status: 'draft' | 'live' | 'paused';
    };
  } | null;
};

/**
 * Provides a bearer token for Signals client-credentials auth, used instead
 * of the static `apiKey` on {@link HttpSignalStackWriterConfig}.
 *
 * Implementations own caching and refresh. Callers must not assume the token
 * is cached.
 *
 * Implementations:
 *   - KeycloakClientCredentialsTokenProvider: client-credentials grant against
 *     a Keycloak realm, cached until about 30s before expiry.
 *   - Fake: in-memory, with `setToken()`/`failNext()` helpers for tests.
 */
export abstract class SignalStackTokenProviderBase {
  /**
   * Returns a valid access token, fetching or refreshing it as needed.
   *
   * @returns ok(token), or err(BaseError) when the grant fails.
   */
  abstract getToken(): Promise<Result<string, BaseError>>;

  /**
   * Discards any cached token so the next {@link getToken} fetches a new one.
   *
   * Used after a 401: a token can be rejected before it expires (for example
   * after a realm key rotation). Callers invalidate and retry once.
   */
  abstract invalidate(): void;
}

/**
 * Port for the Signals endpoints the aggregator calls.
 *
 * Implementations:
 *   - Http: fetch-based adapter for
 *     `POST /api/v1/accounts`, `POST /api/v1/accounts/search`,
 *     `POST /api/v1/items`, `GET /api/v1/items`, `PATCH /api/v1/items/{id}`,
 *     `POST /api/v1/admin/aggregator/upsert`,
 *     `GET /api/v1/aggregator/dashboard[/export]`, and
 *     `POST /api/v1/aggregator/item/verification/attach`.
 *   - InMemory: Map-backed implementation for unit tests.
 *   - Fake: in-memory with a `seed()` helper for consumer tests.
 */
export abstract class SignalStackWriterBase {
  /**
   * Onboards one participant under the aggregator's signalstack organisation.
   *
   * Sends `x-acting-org-id: {input.actingOrgId}`. Creates or finds the account
   * by phone/email, then writes the profile. A link submission whose account
   * already holds the profile returns `already_registered`; a bulk row updates
   * the held profile instead.
   *
   * @param input - Participant payload, actingOrgId, and channel/source.
   * @returns ok(SignalStackOnboardParticipantResult) on 2xx; err(BaseError) otherwise.
   */
  abstract onboard(
    input: SignalStackOnboardParticipantInput,
  ): Promise<Result<SignalStackOnboardParticipantResult, BaseError>>;

  /**
   * Creates or finds the aggregator's organisation in signalstack.
   *
   * Idempotent on `external_id`: repeat calls return the same `org_id`. Called
   * at admin approval and again at login if the Keycloak attribute is missing.
   *
   * @param input - external_id (our aggregator UUID), display name, and slug.
   * @returns ok(SignalStackAggregator) on 2xx; err(BaseError) otherwise.
   */
  abstract upsertAggregator(
    input: SignalStackUpsertAggregatorInput,
  ): Promise<Result<SignalStackAggregator, BaseError>>;

  /**
   * Fetches the dashboard rollup and paginated participant list.
   *
   * Sends `x-acting-org-id: {query.actingOrgId}`. Signalstack caches the
   * rollup for `metadata.ttl_seconds`; the response is returned unchanged.
   *
   * @param query - actingOrgId plus optional page/limit/status/domain.
   * @returns ok(SignalStackDashboardPage) on 2xx; err(BaseError) otherwise.
   */
  abstract fetchDashboard(
    query: SignalStackDashboardQuery,
  ): Promise<Result<SignalStackDashboardPage, BaseError>>;

  /**
   * Exports the aggregator dashboard as CSV.
   *
   * Sends `x-acting-org-id: {query.actingOrgId}` and `accept: text/csv`. The
   * CSV body is returned unchanged.
   *
   * @param query - actingOrgId plus optional status/domain filter.
   * @returns ok(SignalStackDashboardExport) on 2xx; err(BaseError) otherwise.
   */
  abstract exportDashboardCsv(
    query: SignalStackDashboardExportQuery,
  ): Promise<Result<SignalStackDashboardExport, BaseError>>;

  /**
   * Fetches decrypted profile data for the given item_ids, 100 per request.
   * Server-side only. The result must never reach a browser unfiltered.
   *
   * @param query - actingOrgId (the aggregator's signalstack org) and itemIds.
   * @returns ok(SignalStackDecryptedProfiles) on 2xx; err(BaseError) otherwise.
   */
  abstract fetchDecryptedProfiles(
    query: SignalStackFetchDecryptedProfilesQuery,
  ): Promise<Result<SignalStackDecryptedProfiles, BaseError>>;

  /**
   * Stores a signed verification record on a profile, making it Verified.
   *
   * Makes one try with no retry of its own, so the caller owns the retry policy.
   * Safe to retry: the same record id returns the same result.
   *
   * @returns err with `details.upstreamCode` (for example `DETAILS_CHANGED`) and, for that code, `details.changedFields`.
   */
  abstract attachVerification(
    input: SignalStackAttachVerificationInput,
  ): Promise<Result<SignalStackAttachVerificationResult, BaseError>>;

  /**
   * Looks up an identity without writing anything. Safe to retry.
   *
   * Returns `user_exists: false` for new identities. For an existing account,
   * `lifecycle_summary` holds the profile in the probed domain that this
   * aggregator holds, or null when there is none. See {@link SignalStackProbeUserResult}.
   *
   * @param input - actingOrgId, email and/or phoneNumber, network, and domain.
   * @returns ok(SignalStackProbeUserResult) on 2xx; err(BaseError) on missing identifiers or failure.
   */
  abstract probeUser(
    input: SignalStackProbeUserInput,
  ): Promise<Result<SignalStackProbeUserResult, BaseError>>;
}
