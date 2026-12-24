/**
 * Fetch-based SignalStackWriter used in production, in the signalstack-writer package.
 *
 * Any non-2xx response, network failure, or unexpected payload becomes an
 * UpstreamError. Methods never throw.
 *
 * Every request goes through {@link HttpSignalStackWriter.requestWithRetry},
 * which applies the per-attempt timeout and retries transport errors,
 * timeouts, `429`, and `5xx` with exponential backoff. Probe, aggregator
 * upsert, and the reads are idempotent. `onboard` sends `Idempotency-Key` on
 * the account and profile creates, so a retry returns the first result.
 */

import type { z } from 'zod';
import {
  AuthError,
  UpstreamError,
  ValidationError,
  toError,
} from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { stripTrailingSlashes } from '@aggregator-dpg/shared-primitives/url';

import {
  SignalStackWriterBase,
  type SignalStackTokenProviderBase,
  type SignalStackAggregator,
  type SignalStackAttachVerificationInput,
  type SignalStackAttachVerificationResult,
  type SignalStackDashboardExport,
  type SignalStackDashboardExportQuery,
  type SignalStackDashboardPage,
  type SignalStackContactCanonical,
  type SignalStackDashboardQuery,
  type SignalStackDecryptedProfileRow,
  type SignalStackDecryptedProfiles,
  type SignalStackFetchDecryptedProfilesQuery,
  type SignalStackOnboardParticipantInput,
  type SignalStackOnboardParticipantResult,
  type SignalStackProbeUserInput,
  type SignalStackProbeUserResult,
  type SignalStackProfileVerification,
  type SignalStackUpsertAggregatorInput,
} from './interface.js';
import {
  AttachVerificationErrorSchema,
  AttachVerificationResponseSchema,
  DashboardResponseSchema,
  AccountSearchResponseSchema,
  AccountSummarySchema,
  ItemListResponseSchema,
  ProblemBodySchema,
  ProfileVerificationSchema,
  ProblemErrorSchema,
  WrittenItemSchema,
  type ItemReadRow,
  UpsertAggregatorResponseSchema,
  readJsonBody,
  responseIssues,
} from './signals-responses.js';
import { resolveConsents, type AccountConsent, type ItemConsent } from './consents.js';
import { isTimeout } from './thrown.js';

export interface HttpSignalStackWriterConfig {
  /** Base URL of the signalstack API, e.g. `http://localhost:2743`. No trailing slash. */
  baseUrl: string;
  /**
   * Admin API key issued by signalstack. Sent as `x-api-key`.
   * Set exactly one of this or {@link tokenProvider}.
   */
  apiKey?: string;
  /**
   * Client-credentials token provider. When set, requests send
   * `Authorization: Bearer <token>` instead of `x-api-key`.
   * Set exactly one of this or {@link apiKey}.
   */
  tokenProvider?: SignalStackTokenProviderBase;
  /**
   * Platform-wide signalstack organisation id, sent as `x-acting-org-id` on
   * `POST /api/v1/admin/aggregator/upsert`. Required for that call only.
   */
  actingOrgId?: string;
  /** Optional fetch override; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Optional per-attempt request timeout in ms; off by default. */
  timeoutMs?: number;
  /**
   * Max retries for transport errors, timeouts, `429`, and `5xx`. Default `2`
   * (3 attempts in total). `0` disables retries. Other `4xx` are never retried.
   */
  maxRetries?: number;
  /**
   * Base backoff in ms between retries; doubles each attempt. Default `200`.
   * `0` removes the delay.
   */
  retryBaseMs?: number;
}

/** How requests authenticate to Signals: an admin API key or a bearer token. */
type SignalStackAuth =
  | { kind: 'apikey'; apiKey: string }
  | { kind: 'bearer'; tokenProvider: SignalStackTokenProviderBase };

/** Fetch init with headers as a plain record, so the 401 retry can replace one header. */
type SignalStackRequestInit = Omit<RequestInit, 'headers'> & { headers: Record<string, string> };

/** Default retry count: three attempts in total ride out a brief Signals restart. */
const DEFAULT_MAX_RETRIES = 2;

/** Default first backoff in ms; it doubles per retry, so the default waits 200 + 400 ms. */
const DEFAULT_RETRY_BASE_MS = 200;

/** Longest status filter kept in the export filename; longer than any Signals status. */
const MAX_FILENAME_STATUS_CHARS = 32;

export class HttpSignalStackWriter extends SignalStackWriterBase {
  private readonly baseUrl: string;
  private readonly auth: SignalStackAuth;
  /**
   * Signalstack organisation id sent as `x-acting-org-id` on the aggregator
   * upsert call. When unset, the upsert returns `SIGNALSTACK_CONFIG_MISSING`.
   */
  private readonly actingOrgId: string | undefined;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number | undefined;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;

  constructor(config: HttpSignalStackWriterConfig) {
    super();
    if (!config.baseUrl) {
      throw new Error('HttpSignalStackWriter requires baseUrl');
    }
    if (config.apiKey && config.tokenProvider) {
      throw new Error(
        'HttpSignalStackWriter accepts only one of apiKey or tokenProvider, not both',
      );
    }
    if (config.tokenProvider) {
      this.auth = { kind: 'bearer', tokenProvider: config.tokenProvider };
    } else if (config.apiKey) {
      this.auth = { kind: 'apikey', apiKey: config.apiKey };
    } else {
      throw new Error('HttpSignalStackWriter requires either apiKey or tokenProvider');
    }
    this.baseUrl = stripTrailingSlashes(config.baseUrl);
    this.actingOrgId = config.actingOrgId;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs;
    this.maxRetries = config.maxRetries ?? DEFAULT_MAX_RETRIES;
    this.retryBaseMs = config.retryBaseMs ?? DEFAULT_RETRY_BASE_MS;
  }

  /**
   * Fetches with a per-attempt timeout and exponential-backoff retry.
   *
   * Retries transport errors, timeouts, `429`, and `5xx`. Other `4xx` are
   * returned at once. When retries run out, the last error is re-thrown or the
   * last `Response` is returned.
   *
   * With a token provider, a `401` gets one extra attempt with a new token.
   * This attempt does not use the retry budget and has no backoff. The
   * `x-api-key` path has no such retry.
   *
   * @param url - Absolute request URL.
   * @param init - Fetch init; the `signal` is supplied per attempt.
   * @param maxRetries - Retries for this call; defaults to the writer's setting.
   * @returns The final `Response` (success, non-retryable, or exhausted).
   * @throws The last transport/timeout error when every attempt threw.
   */
  private async requestWithRetry(
    url: string,
    init: SignalStackRequestInit,
    maxRetries: number = this.maxRetries,
  ): Promise<Response> {
    let currentInit = init;
    let remintDone = false;
    // Counts retries only; the 401 token refresh does not use the budget.
    let attempt = 0;
    for (;;) {
      try {
        const res = await this.fetchOnce(url, currentInit);

        if (res.status === 401 && this.auth.kind === 'bearer' && !remintDone) {
          remintDone = true;
          this.auth.tokenProvider.invalidate();
          const refreshed = await this.auth.tokenProvider.getToken();
          // If the refresh fails, return the original 401 (SIGNALSTACK_FORBIDDEN).
          if (refreshed.success) {
            currentInit = {
              ...currentInit,
              headers: { ...currentInit.headers, authorization: `Bearer ${refreshed.value}` },
            };
            continue;
          }
          return res;
        }

        if (attempt < maxRetries && isRetryableStatus(res.status)) {
          await this.backoff(attempt);
          attempt += 1;
          continue;
        }
        return res;
      } catch (e) {
        if (attempt < maxRetries) {
          await this.backoff(attempt);
          attempt += 1;
          continue;
        }
        throw e;
      }
    }
    // Unreachable: the loop always returns or throws.
  }

  /** One fetch attempt, aborted after `timeoutMs` when that is set. */
  private async fetchOnce(url: string, init: SignalStackRequestInit): Promise<Response> {
    const controller = this.timeoutMs ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : undefined;
    try {
      return await this.fetchImpl(url, {
        ...init,
        ...(controller ? { signal: controller.signal } : {}),
      });
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /** Sleeps for `retryBaseMs * 2^attempt` ms before the next retry. */
  private backoff(attempt: number): Promise<void> {
    const ms = this.retryBaseMs * 2 ** attempt;
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /**
   * Builds the auth and content-type headers for a request.
   *
   * Uses `Authorization: Bearer <token>` when a
   * {@link SignalStackTokenProviderBase} is set, else `x-api-key`. The token is
   * requested on every call; the provider handles caching. Retries reuse the
   * same headers.
   *
   * @returns ok(headers), or the token provider's error.
   */
  private async buildHeaders(): Promise<Result<Record<string, string>, BaseError>> {
    if (this.auth.kind === 'bearer') {
      const tokenResult = await this.auth.tokenProvider.getToken();
      if (!tokenResult.success) return err(tokenResult.error);
      return ok({
        'content-type': 'application/json',
        authorization: `Bearer ${tokenResult.value}`,
      });
    }
    return ok({
      'content-type': 'application/json',
      'x-api-key': this.auth.apiKey,
    });
  }

  /**
   * Onboards one participant: `POST /accounts`, then the profile.
   *
   * With an item, a profile this aggregator already holds for the network and
   * domain is not created again: a link submission returns it as
   * `already_registered`, and a bulk row updates it with `PATCH /items/{id}`.
   * Account and profile creates carry `Idempotency-Key`, so a retry after a
   * lost reply returns the first result.
   */
  override async onboard(
    input: SignalStackOnboardParticipantInput,
  ): Promise<Result<SignalStackOnboardParticipantResult, BaseError>> {
    const guardErr = this.guardInput(input);
    if (guardErr) return err(guardErr);
    const consents = resolveConsents(input);
    if (!consents.success) return consents;

    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': input.actingOrgId,
      ...(input.requestId ? { 'x-request-id': input.requestId } : {}),
    };

    try {
      const account = await this.createAccount(input, consents.value.account, headers);
      if (!account.success) return account;
      const accountId = account.value.account_id;
      if ((input.submit_mode ?? 'with_item') === 'account_only') {
        return ok({ user_id: accountId, profile_item_id: '', onboarded_at: '' });
      }

      const held = account.value.held_items.find(
        (it) =>
          it.item_network === input.network &&
          it.item_domain === input.domain &&
          it.lifecycle_status !== 'retired',
      );
      if (held) {
        return await this.onHeldProfile(
          input,
          accountId,
          held.item_id,
          held.lifecycle_status,
          headers,
        );
      }
      return await this.createProfile(input, accountId, consents.value.item, headers);
    } catch (e) {
      return err(this.transportError('onboard', e));
    }
  }

  /** `POST /accounts`: creates or finds the participant's account. */
  private async createAccount(
    input: SignalStackOnboardParticipantInput,
    consents: AccountConsent[] | undefined,
    headers: Record<string, string>,
  ): Promise<Result<z.output<typeof AccountSummarySchema>, BaseError>> {
    const body: Record<string, unknown> = {
      name: input.name,
      channel: input.channel,
      source_id: input.source_id,
      network: input.network,
      domain: input.domain,
    };
    // Omit empty email/phone; Signals rejects null for these fields.
    if (input.phoneNumber) body.phone_number = input.phoneNumber;
    if (input.email) body.email = input.email;
    if (typeof input.age === 'number') body.age = input.age;
    if (consents) body.consents = consents;

    const res = await this.requestWithRetry(`${this.baseUrl}/api/v1/accounts`, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': input.idempotencyKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) return err((await readRefusal(res)).toError('account create'));
    const json = await readJsonBody(res, 'signalstack account create');
    if (!json.success) return json;
    const parsed = AccountSummarySchema.safeParse(json.value);
    if (!parsed.success) return err(badResponseError('account create', parsed.error));
    return ok(parsed.data);
  }

  /** `POST /items`: creates the profile on the account. */
  private async createProfile(
    input: SignalStackOnboardParticipantInput,
    accountId: string,
    consent: ItemConsent | undefined,
    headers: Record<string, string>,
  ): Promise<Result<SignalStackOnboardParticipantResult, BaseError>> {
    const body: Record<string, unknown> = {
      item_network: input.network,
      item_domain: input.domain,
      item_type: input.item_type,
      item_state: input.profile,
      account_id: accountId,
      source_id: input.source_id,
      channel: input.channel,
    };
    // Omitted when empty so Signals geocodes the address in item_state.
    if (input.item_locations && input.item_locations.length > 0) {
      body.item_locations = input.item_locations;
    }
    if (consent) body.consent = consent;

    const res = await this.requestWithRetry(`${this.baseUrl}/api/v1/items`, {
      method: 'POST',
      headers: { ...headers, 'idempotency-key': input.idempotencyKey },
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      const refusal = await readRefusal(res);
      // Another request created the profile between the account call and this one.
      if (refusal.heldItemId) {
        return this.onHeldProfile(input, accountId, refusal.heldItemId, null, headers);
      }
      return err(refusal.toError('profile create'));
    }
    return writtenProfile(res, accountId, 'profile create');
  }

  /**
   * Handles a profile the account already holds: a link submission is told it
   * is already registered; a bulk row updates the profile.
   */
  private async onHeldProfile(
    input: SignalStackOnboardParticipantInput,
    accountId: string,
    itemId: string,
    lifecycle: string | null,
    headers: Record<string, string>,
  ): Promise<Result<SignalStackOnboardParticipantResult, BaseError>> {
    if (input.channel === 'link') {
      const lifecycleStatus = resumableLifecycle(lifecycle);
      return ok({
        user_id: accountId,
        profile_item_id: itemId,
        onboarded_at: '',
        already_registered: true,
        ...(lifecycleStatus ? { lifecycle_status: lifecycleStatus } : {}),
      });
    }
    return this.updateProfile(input, accountId, itemId, headers);
  }

  /** `GET /items/{id}` for the ETag, then `PATCH /items/{id}` with `If-Match`. */
  private async updateProfile(
    input: SignalStackOnboardParticipantInput,
    accountId: string,
    itemId: string,
    headers: Record<string, string>,
  ): Promise<Result<SignalStackOnboardParticipantResult, BaseError>> {
    const url = `${this.baseUrl}/api/v1/items/${encodeURIComponent(itemId)}`;
    const current = await this.requestWithRetry(url, { method: 'GET', headers });
    if (!current.ok) return err((await readRefusal(current)).toError('profile read'));
    const etag = current.headers.get('etag');
    if (!etag) {
      return err(
        new UpstreamError('signalstack profile read returned no ETag', {
          code: 'SIGNALSTACK_BAD_RESPONSE',
        }),
      );
    }

    const body: Record<string, unknown> = { item_state: input.profile };
    if (input.item_locations && input.item_locations.length > 0) {
      body.item_locations = input.item_locations;
    }
    const res = await this.requestWithRetry(url, {
      method: 'PATCH',
      headers: { ...headers, 'content-type': 'application/merge-patch+json', 'if-match': etag },
      body: JSON.stringify(body),
    });
    if (!res.ok) return err((await readRefusal(res)).toError('profile update'));
    return writtenProfile(res, accountId, 'profile update');
  }

  /**
   * Calls `POST /api/v1/admin/aggregator/upsert` with the configured
   * `x-acting-org-id`. Idempotent on `external_id`, so it is safe to retry.
   *
   * @param input - external_id (coordinator `users.id`), display name, slug, optional metadata.
   * @returns ok(SignalStackAggregator) on 2xx with a non-empty `org_id`; err(BaseError) otherwise.
   */
  override async upsertAggregator(
    input: SignalStackUpsertAggregatorInput,
  ): Promise<Result<SignalStackAggregator, BaseError>> {
    if (!input?.external_id || !input?.name || !input?.slug) {
      return err(
        new ValidationError('external_id, name, and slug are required', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }
    if (!this.actingOrgId) {
      return err(
        new UpstreamError('actingOrgId is required for aggregator upsert', {
          code: 'SIGNALSTACK_CONFIG_MISSING',
        }),
      );
    }

    const url = `${this.baseUrl}/api/v1/admin/aggregator/upsert`;
    const body: Record<string, unknown> = {
      external_id: input.external_id,
      name: input.name,
      slug: input.slug,
    };
    if (input.domains && input.domains.length > 0) body.domains = input.domains;
    if (input.metadata) body.metadata = input.metadata;

    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': this.actingOrgId,
      ...(input.requestId ? { 'x-request-id': input.requestId } : {}),
    };

    try {
      const res = await this.requestWithRetry(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });
      return await this.parseUpsertResponse(res, input);
    } catch (e) {
      return err(this.transportError('aggregator upsert', e));
    }
  }

  /**
   * Maps a signalstack aggregator-upsert response to a Result.
   *
   * Signals returns only `{ org_id, created }`, so the other aggregator fields
   * come from the request.
   */
  private async parseUpsertResponse(
    res: Response,
    input: SignalStackUpsertAggregatorInput,
  ): Promise<Result<SignalStackAggregator, BaseError>> {
    if (!res.ok) {
      const bodyText = await safeReadText(res);
      const upstreamMsg = extractUpstreamMessage(bodyText);
      const message = upstreamMsg
        ? `signalstack aggregator upsert returned ${res.status}: ${upstreamMsg}`
        : `signalstack aggregator upsert returned ${res.status}`;
      return err(
        new UpstreamError(message, {
          code: this.codeForStatus(res.status),
          details: { status: res.status },
        }),
      );
    }
    const json = await readJsonBody(res, 'signalstack aggregator upsert');
    if (!json.success) return json;
    const parsed = UpsertAggregatorResponseSchema.safeParse(json.value);
    if (!parsed.success) return err(badResponseError('aggregator upsert', parsed.error));
    return ok({
      org_id: parsed.data.org_id,
      external_id: input.external_id,
      name: input.name,
      slug: input.slug,
      ...(input.metadata ? { metadata: input.metadata } : {}),
    });
  }

  /**
   * Fetches the aggregator dashboard payload from signalstack.
   *
   * Sends `page`, `limit`, `status`, `lifecycle`, `refresh` and the verification and joining filters. `domain` is
   * not sent; signalstack does not accept it.
   *
   * @param query - actingOrgId plus optional pagination/status/domain.
   * @returns ok(SignalStackDashboardPage) on 2xx; err(BaseError) otherwise.
   */
  override async fetchDashboard(
    query: SignalStackDashboardQuery,
  ): Promise<Result<SignalStackDashboardPage, BaseError>> {
    if (!query?.actingOrgId) {
      return err(
        new ValidationError('actingOrgId is required for dashboard fetch', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }

    const params = new URLSearchParams();
    if (query.page !== undefined) params.set('page', String(query.page));
    if (query.limit !== undefined) params.set('limit', String(query.limit));
    if (query.status) params.set('status', query.status);
    if (query.lifecycle && query.lifecycle.length > 0)
      params.set('lifecycle', query.lifecycle.join(','));
    if (query.refresh) params.set('refresh', 'true');
    if (query.verification) params.set('verification', query.verification);
    if (query.joinedOnFrom) params.set('joined_on_from', query.joinedOnFrom);
    if (query.joinedOnTo) params.set('joined_on_to', query.joinedOnTo);
    if (query.onboardedVia && query.onboardedVia.length > 0)
      params.set('onboarded_via', query.onboardedVia.join(','));
    const qs = params.toString();
    const url = `${this.baseUrl}/api/v1/aggregator/dashboard${qs ? `?${qs}` : ''}`;

    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': query.actingOrgId,
      ...(query.requestId ? { 'x-request-id': query.requestId } : {}),
    };

    try {
      const res = await this.requestWithRetry(url, {
        method: 'GET',
        headers,
      });

      if (!res.ok) {
        const bodyText = await safeReadText(res);
        const upstreamMsg = extractUpstreamMessage(bodyText);
        const message = upstreamMsg
          ? `signalstack dashboard returned ${res.status}: ${upstreamMsg}`
          : `signalstack dashboard returned ${res.status}`;
        return err(
          new UpstreamError(message, {
            code: this.codeForStatus(res.status),
            details: { status: res.status },
          }),
        );
      }

      const json = await readJsonBody(res, 'signalstack dashboard');
      if (!json.success) return json;
      const parsed = DashboardResponseSchema.safeParse(json.value);
      if (!parsed.success) return err(badResponseError('dashboard', parsed.error));
      return ok(parsed.data);
    } catch (e) {
      return err(this.transportError('dashboard', e));
    }
  }

  /**
   * Downloads the aggregator dashboard as a CSV file from signalstack.
   *
   * Sends `status` and `refresh` only; `domain` is not sent. Requests
   * `accept: text/csv` and returns the raw CSV body. The default filename has
   * the status filter and the UTC date.
   *
   * @param query - actingOrgId plus optional status/domain.
   * @returns ok(SignalStackDashboardExport) on 2xx; err(BaseError) otherwise.
   */
  override async exportDashboardCsv(
    query: SignalStackDashboardExportQuery,
  ): Promise<Result<SignalStackDashboardExport, BaseError>> {
    if (!query?.actingOrgId) {
      return err(
        new ValidationError('actingOrgId is required for dashboard export', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }

    const params = new URLSearchParams();
    if (query.status) params.set('status', query.status);
    if (query.refresh) params.set('refresh', 'true');
    const qs = params.toString();
    const url = `${this.baseUrl}/api/v1/aggregator/dashboard/export${qs ? `?${qs}` : ''}`;

    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': query.actingOrgId,
      accept: 'text/csv',
      ...(query.requestId ? { 'x-request-id': query.requestId } : {}),
    };

    try {
      const res = await this.requestWithRetry(url, {
        method: 'GET',
        headers,
      });

      if (!res.ok) {
        const bodyText = await safeReadText(res);
        const upstreamMsg = extractUpstreamMessage(bodyText);
        const message = upstreamMsg
          ? `signalstack dashboard export returned ${res.status}: ${upstreamMsg}`
          : `signalstack dashboard export returned ${res.status}`;
        return err(
          new UpstreamError(message, {
            code: this.codeForStatus(res.status),
            details: { status: res.status },
          }),
        );
      }

      const csv = await safeReadText(res);
      if (!csv) {
        return err(
          new UpstreamError('signalstack dashboard export returned empty body', {
            code: 'SIGNALSTACK_BAD_RESPONSE',
          }),
        );
      }
      return ok({ csv, filename: buildDefaultExportFilename(query.status) });
    } catch (e) {
      return err(this.transportError('dashboard export', e));
    }
  }

  /**
   * Reads decrypted profiles with `GET /items?item_id=…&reveal=…`, at most
   * {@link ITEM_READ_CHUNK} ids per request. Ids Signals does not return, or
   * returns with `reveal_failed`, are listed in `skipped`.
   */
  override async fetchDecryptedProfiles(
    query: SignalStackFetchDecryptedProfilesQuery,
  ): Promise<Result<SignalStackDecryptedProfiles, BaseError>> {
    if (!query?.actingOrgId) {
      return err(
        new ValidationError('actingOrgId is required for decrypted profile fetch', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }
    if (!Array.isArray(query.itemIds) || query.itemIds.length === 0) {
      return err(
        new ValidationError('itemIds must be a non-empty array', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }

    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': query.actingOrgId,
      ...(query.requestId ? { 'x-request-id': query.requestId } : {}),
    };

    const ids = [...new Set(query.itemIds)];
    const profiles: SignalStackDecryptedProfileRow[] = [];
    const skipped: string[] = [];
    try {
      for (let start = 0; start < ids.length; start += ITEM_READ_CHUNK) {
        const chunk = ids.slice(start, start + ITEM_READ_CHUNK);
        const res = await this.requestWithRetry(
          `${this.baseUrl}/api/v1/items?${itemReadParams(chunk, query).toString()}`,
          { method: 'GET', headers },
        );
        if (!res.ok) return err((await readRefusal(res)).toError('profile read'));
        const json = await readJsonBody(res, 'signalstack profile read');
        if (!json.success) return json;
        const parsed = ItemListResponseSchema.safeParse(json.value);
        if (!parsed.success) return err(badResponseError('profile read', parsed.error));

        const mapped = mapChunk(chunk, parsed.data.data, query);
        if (!mapped.success) return err(badResponseError('profile read', mapped.error));
        profiles.push(...mapped.profiles);
        skipped.push(...mapped.skipped);
      }
      return ok({ profiles, skipped });
    } catch (e) {
      return err(this.transportError('profile read', e));
    }
  }

  override async attachVerification(
    input: SignalStackAttachVerificationInput,
  ): Promise<Result<SignalStackAttachVerificationResult, BaseError>> {
    if (!input?.actingOrgId || !input.itemId) {
      return err(
        new ValidationError('actingOrgId and itemId are required for verification attach', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }

    const url = `${this.baseUrl}/api/v1/items/${encodeURIComponent(input.itemId)}/verification`;
    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': input.actingOrgId,
      ...(input.requestId ? { 'x-request-id': input.requestId } : {}),
      ...(input.idempotencyKey ? { 'idempotency-key': input.idempotencyKey } : {}),
    };

    try {
      const res = await this.requestWithRetry(
        url,
        {
          method: 'PUT',
          headers,
          body: JSON.stringify({
            source: input.source,
            upload_id: input.uploadId,
            ...(input.verify ? { verify: input.verify } : {}),
            ...(input.revoke ? { revoke: input.revoke } : {}),
            ...(input.signedRecord ? { signed_record: input.signedRecord } : {}),
          }),
        },
        0,
      );

      if (!res.ok) {
        return err(
          new UpstreamError(`signalstack verification attach returned ${res.status}`, {
            code: this.codeForStatus(res.status),
            details: { status: res.status, ...(await readAttachRefusal(res)) },
          }),
        );
      }

      const json = await readJsonBody(res, 'signalstack verification attach');
      if (!json.success) return json;
      const parsed = AttachVerificationResponseSchema.safeParse(json.value);
      if (!parsed.success) return err(badResponseError('verification attach', parsed.error));
      return ok(parsed.data);
    } catch (e) {
      return err(this.transportError('verification attach', e));
    }
  }

  /**
   * Read-only identity probe via `POST /accounts/search`. Safe to retry.
   *
   * Signals returns at most one account, with only the profiles in this
   * aggregator's custody. The result is mapped to {@link SignalStackProbeUserResult}.
   * The phone number is matched when given, else the email.
   *
   * @param input - actingOrgId, email and/or phoneNumber, network, and domain.
   * @returns ok(SignalStackProbeUserResult) on 2xx; err(BaseError) otherwise.
   */
  override async probeUser(
    input: SignalStackProbeUserInput,
  ): Promise<Result<SignalStackProbeUserResult, BaseError>> {
    if (!input?.actingOrgId) {
      return err(
        new ValidationError('actingOrgId is required', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }
    if (!input.email && !input.phoneNumber) {
      return err(
        new ValidationError('email or phoneNumber required', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }
    if (!input.network || !input.domain) {
      return err(
        new ValidationError('network and domain are required', {
          code: 'SIGNALSTACK_INPUT_INVALID',
        }),
      );
    }

    // Signals takes exactly one identifier; the phone number is the primary one.
    const body = {
      ...(input.phoneNumber ? { phone_number: input.phoneNumber } : { email: input.email }),
      network: input.network,
      domain: input.domain,
    };
    const headersResult = await this.buildHeaders();
    if (!headersResult.success) return err(headersResult.error);
    const headers = {
      ...headersResult.value,
      'x-acting-org-id': input.actingOrgId,
      ...(input.requestId ? { 'x-request-id': input.requestId } : {}),
    };

    try {
      const res = await this.requestWithRetry(`${this.baseUrl}/api/v1/accounts/search`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
      });

      if (!res.ok) {
        const refusal = await readRefusal(res);
        const message = refusal.message('probe');
        const options = { code: this.codeForStatus(res.status), details: { status: res.status } };
        if (res.status === 400 || res.status === 422)
          return err(new ValidationError(message, options));
        if (res.status === 401 || res.status === 403) return err(new AuthError(message, options));
        return err(new UpstreamError(message, options));
      }

      const json = await readJsonBody(res, 'signalstack probe');
      if (!json.success) return json;
      const parsed = AccountSearchResponseSchema.safeParse(json.value);
      if (!parsed.success) return err(badResponseError('probe', parsed.error));
      const account = parsed.data.data[0];
      if (!account) return ok({ user_exists: false, lifecycle_summary: null });

      const held = account.held_items.find(
        (it) => it.item_network === input.network && it.item_domain === input.domain,
      );
      // No profile here, or a retired one: this aggregator may create a profile.
      if (!held || held.lifecycle_status === 'retired') {
        return ok({ user_exists: true, lifecycle_summary: null });
      }
      const lifecycleStatus = resumableLifecycle(held.lifecycle_status);
      if (!lifecycleStatus) {
        return err(
          new UpstreamError(
            `signalstack probe returned unknown lifecycle_status: ${held.lifecycle_status}`,
            { code: 'SIGNALSTACK_BAD_RESPONSE' },
          ),
        );
      }
      return ok({
        user_exists: true,
        lifecycle_summary: {
          primary_item: { item_id: held.item_id, lifecycle_status: lifecycleStatus },
        },
      });
    } catch (e) {
      return err(this.transportError('probe', e));
    }
  }

  private guardInput(input: SignalStackOnboardParticipantInput): BaseError | null {
    // Input errors are ValidationError with code SIGNALSTACK_INPUT_INVALID.
    if (!input?.actingOrgId) {
      return new ValidationError('actingOrgId is required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    if (!input.name) {
      return new ValidationError('name is required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    const hasEmail = Boolean(input.email);
    const hasPhone = Boolean(input.phoneNumber);
    if (!hasEmail && !hasPhone) {
      return new ValidationError('either email or phoneNumber is required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    if (!input.network || !input.domain || !input.item_type) {
      return new ValidationError('network, domain, and item_type are required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    if (!input.source_id || !input.channel) {
      return new ValidationError('channel and source_id are required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    if (!input.profile || typeof input.profile !== 'object') {
      return new ValidationError('profile is required', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      });
    }
    return null;
  }

  /** The writer code for a non-2xx status. */
  private codeForStatus(status: number): string {
    return codeForStatus(status);
  }

  /**
   * Maps a thrown request error to an UpstreamError.
   *
   * @param operation - Operation name used in the message, e.g. `onboard`.
   * @param e - The value thrown by {@link requestWithRetry} or by reading the body.
   */
  private transportError(operation: string, e: unknown): UpstreamError {
    const cause = toError(e);
    const aborted = isTimeout(e);
    return new UpstreamError(
      aborted
        ? `signalstack ${operation} timed out after ${this.timeoutMs}ms`
        : `signalstack ${operation} transport failure: ${cause.message}`,
      { cause, code: aborted ? 'SIGNALSTACK_TIMEOUT' : 'SIGNALSTACK_TRANSPORT_FAILED' },
    );
  }
}

/** Most item ids one `GET /items` request may name; Signals' limit. */
const ITEM_READ_CHUNK = 100;

/** Signals codes for a consent version that is no longer current; both mean the same. */
const STALE_CONSENT_CODES: ReadonlySet<string> = new Set([
  'CONSENT_VERSION_MISMATCH',
  'CONSENT_VERSION_STALE',
]);

/** Lifecycle statuses a participant can resume; `null` for any other value. */
function resumableLifecycle(status: string | null | undefined): 'draft' | 'live' | 'paused' | null {
  return status === 'draft' || status === 'live' || status === 'paused' ? status : null;
}

/** Parses a written profile (`POST /items` or `PATCH /items/{id}`) into the onboard result. */
async function writtenProfile(
  res: Response,
  accountId: string,
  operation: string,
): Promise<Result<SignalStackOnboardParticipantResult, BaseError>> {
  const json = await readJsonBody(res, `signalstack ${operation}`);
  if (!json.success) return json;
  const parsed = WrittenItemSchema.safeParse(json.value);
  if (!parsed.success) return err(badResponseError(operation, parsed.error));
  const lifecycleStatus = resumableLifecycle(parsed.data.lifecycle_status);
  return ok({
    user_id: accountId,
    profile_item_id: parsed.data.item_id,
    onboarded_at: parsed.data.updated_at ?? '',
    ...(lifecycleStatus ? { lifecycle_status: lifecycleStatus } : {}),
  });
}

/** Query string for one `GET /items` chunk. */
function itemReadParams(
  itemIds: string[],
  query: SignalStackFetchDecryptedProfilesQuery,
): URLSearchParams {
  const reveal: string[] = [];
  // Private values are needed for any item_state field and for verification detail.
  if (query.fields === undefined || query.fields.length > 0 || query.verification) {
    reveal.push('private_state');
  }
  if (query.contact === true || (Array.isArray(query.contact) && query.contact.length > 0)) {
    reveal.push('contact');
  }
  const params = new URLSearchParams({
    item_id: itemIds.join(','),
    limit: String(ITEM_READ_CHUNK),
  });
  if (reveal.length > 0) params.set('reveal', reveal.join(','));
  params.set('include', 'verification');
  return params;
}

/**
 * Maps one chunk's rows in the order of its ids.
 *
 * An id Signals did not return, or returned with `reveal_failed`, is skipped.
 */
function mapChunk(
  chunk: string[],
  rows: ItemReadRow[],
  query: SignalStackFetchDecryptedProfilesQuery,
):
  | { success: true; profiles: SignalStackDecryptedProfileRow[]; skipped: string[] }
  | { success: false; error: z.ZodError } {
  const returned = new Map(rows.map((row) => [row.item_id, row]));
  const profiles: SignalStackDecryptedProfileRow[] = [];
  const skipped: string[] = [];
  for (const id of chunk) {
    const row = returned.get(id);
    if (!row || row.reveal_failed) {
      skipped.push(id);
      continue;
    }
    const mapped = toDecryptedRow(row, query);
    if (!mapped.success) return mapped;
    profiles.push(mapped.data);
  }
  return { success: true, profiles, skipped };
}

/**
 * Maps one `GET /items` row to the decrypted-profile row.
 *
 * `item_state` keeps only `query.fields` when set; with verification and no
 * `fields`, it keeps only the verification fields. The full verification block
 * is parsed only when `query.verification` asked for it.
 */
function toDecryptedRow(
  row: ItemReadRow,
  query: SignalStackFetchDecryptedProfilesQuery,
): { success: true; data: SignalStackDecryptedProfileRow } | { success: false; error: z.ZodError } {
  let verification: SignalStackProfileVerification | undefined;
  if (query.verification && row.verification) {
    const parsed = ProfileVerificationSchema.safeParse(row.verification);
    if (!parsed.success) return parsed;
    verification = parsed.data;
  }
  const state = row.item_state ?? {};
  const keep =
    query.fields ??
    (verification ? [...verification.required, ...verification.optional] : undefined);
  const itemState = keep
    ? Object.fromEntries(Object.entries(state).filter(([key]) => keep.includes(key)))
    : state;

  let contact: SignalStackDecryptedProfileRow['contact'];
  if (query.contact && row.contact) {
    const wanted: SignalStackContactCanonical[] = Array.isArray(query.contact)
      ? query.contact
      : ['name', 'email', 'phone'];
    const source = row.contact;
    contact = Object.fromEntries(wanted.map((key) => [key, source[key]]));
  }
  const signedAt = row.verification?.status === 'verified' ? row.verification.verified_at : null;
  return {
    success: true,
    data: {
      item_id: row.item_id,
      item_network: row.item_network,
      item_domain: row.item_domain,
      item_type: row.item_type,
      item_state: itemState,
      ...(contact ? { contact } : {}),
      ...(verification ? { verification } : {}),
      verification_status: row.verification_status,
      verified_fields: row.verified_fields,
      signed_at: signedAt,
      created_at: row.created_at,
      updated_at: row.updated_at,
    },
  };
}

/** A non-2xx Signals reply, read once. */
interface Refusal {
  /** The held profile id of a `409 profile_exists`, else `null`. */
  heldItemId: string | null;
  /** The operator message for this reply. */
  message(operation: string): string;
  /** The reply as an UpstreamError carrying Signals' code, message and per-field errors. */
  toError(operation: string): UpstreamError;
}

/** Reads a non-2xx Signals reply (problem+json, or the older JSON error body). */
async function readRefusal(res: Response): Promise<Refusal> {
  const bodyText = await safeReadText(res);
  const upstreamMsg = extractUpstreamMessage(bodyText);
  const upstreamCode = extractUpstreamCode(bodyText);
  const message = (operation: string): string =>
    upstreamMsg
      ? `signalstack ${operation} returned ${res.status}: ${upstreamMsg}`
      : `signalstack ${operation} returned ${res.status}`;
  return {
    heldItemId: res.status === 409 ? extractHeldItemId(bodyText) : null,
    message,
    toError: (operation) => {
      // `signalsMessage` is safe to show end users; `message` is for operators.
      const signalsMessage = extractUpstreamMessageText(bodyText);
      const signalsFields = extractUpstreamFields(bodyText);
      return new UpstreamError(message(operation), {
        code: refusalCode(res.status, upstreamCode),
        details: {
          status: res.status,
          ...(signalsMessage ? { signalsMessage } : {}),
          ...(upstreamCode ? { upstreamCode } : {}),
          ...(signalsFields ? { signalsFields } : {}),
        },
      });
    },
  };
}

/**
 * Picks the writer code for a refused write.
 *
 * The per-user profile cap, an out-of-country coordinate and a stale consent
 * version get their own codes; anything else uses the status-based code.
 */
function refusalCode(status: number, upstreamCode: string | null): string {
  if (upstreamCode === 'PROFILE_LIMIT_REACHED') return 'SIGNALSTACK_PROFILE_LIMIT_REACHED';
  if (upstreamCode === 'LOCATION_OUTSIDE_COUNTRY') return 'SIGNALSTACK_LOCATION_OUTSIDE_COUNTRY';
  if (upstreamCode && STALE_CONSENT_CODES.has(upstreamCode)) {
    return 'SIGNALSTACK_CONSENT_VERSION_STALE';
  }
  return codeForStatus(status);
}

/** The writer code for a non-2xx status. */
function codeForStatus(status: number): string {
  if (status === 400 || status === 422) return 'SIGNALSTACK_BAD_REQUEST';
  if (status === 401 || status === 403) return 'SIGNALSTACK_FORBIDDEN';
  if (status === 404) return 'SIGNALSTACK_NOT_FOUND';
  if (status === 409) return 'SIGNALSTACK_CONFLICT';
  if (status === 412 || status === 428) return 'SIGNALSTACK_PRECONDITION_FAILED';
  if (status >= 500) return 'SIGNALSTACK_SERVER_ERROR';
  return 'SIGNALSTACK_UPSTREAM_ERROR';
}

/** The held profile id from a `409 profile_exists` body (problem `errors[]` or a top-level `item_id`). */
function extractHeldItemId(bodyText: string): string | null {
  const body = ProblemBodySchema.safeParse(parseJsonObject(bodyText));
  if (!body.success) return null;
  for (const entry of body.data.errors ?? []) {
    const parsed = ProblemErrorSchema.safeParse(entry);
    if (parsed.success && parsed.data.code === 'profile_exists' && parsed.data.item_id) {
      return parsed.data.item_id;
    }
  }
  const itemId = body.data['item_id'];
  return extractUpstreamCode(bodyText) === 'PROFILE_EXISTS' && typeof itemId === 'string'
    ? itemId
    : null;
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}

/** Signals names each field that changed after signing as `/item_state/<field>`. */
const CHANGED_FIELD_POINTER = '/item_state/';

/** Reads Signals' refusal code and changed fields from a 4xx attach; a 5xx carries no refusal. */
async function readAttachRefusal(
  res: Response,
): Promise<{ upstreamCode?: string; changedFields?: string[] }> {
  if (res.status >= 500) return {};
  const refusal = AttachVerificationErrorSchema.safeParse(parseJsonObject(await safeReadText(res)));
  if (!refusal.success) return {};
  const changedFields = (refusal.data.errors ?? []).flatMap((e) =>
    e.code === 'field_changed' && e.pointer?.startsWith(CHANGED_FIELD_POINTER)
      ? [e.pointer.slice(CHANGED_FIELD_POINTER.length)]
      : [],
  );
  return {
    upstreamCode: refusal.data.error,
    ...(changedFields.length > 0 ? { changedFields } : {}),
  };
}

/**
 * Builds the error for a 2xx response that does not match its schema.
 *
 * The message and details hold field paths and issue codes only. The
 * response can hold participant data, so it is never attached.
 */
function badResponseError(
  operation: string,
  error: z.ZodError,
  pathPrefix: string = '',
): UpstreamError {
  const issues = responseIssues(error, pathPrefix);
  const where = issues.map((issue) => `${issue.path || '(root)'} (${issue.code})`).join(', ');
  return new UpstreamError(`signalstack ${operation} returned an unexpected payload: ${where}`, {
    code: 'SIGNALSTACK_BAD_RESPONSE',
    details: { issues },
  });
}

/** Parses a JSON error body. Returns `null` for an empty, non-JSON, or non-object body. */
function parseJsonObject(bodyText: string): Record<string, unknown> | null {
  if (!bodyText) return null;
  try {
    const parsed: unknown = JSON.parse(bodyText);
    return isObject(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

/** Whether a status is worth a retry: rate limited or a server error. */
function isRetryableStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** Reads `obj[key]` when it is a string. */
function stringField(obj: Record<string, unknown>, key: string): string | null {
  const value = obj[key];
  return typeof value === 'string' ? value : null;
}

/**
 * Extracts Signals' machine error code from a JSON error body, upper-cased.
 *
 * Reads the problem+json `code` (snake case) first, then the older `error`
 * field, so `profile_exists` and `PROFILE_EXISTS` both read as `PROFILE_EXISTS`.
 */
function extractUpstreamCode(bodyText: string): string | null {
  const obj = parseJsonObject(bodyText);
  if (!obj) return null;
  const code = stringField(obj, 'code');
  if (code) return code.toUpperCase();
  const errField = obj['error'];
  if (typeof errField === 'string') return errField;
  return isObject(errField) ? stringField(errField, 'code') : null;
}

/**
 * Extracts the per-field error map from a JSON error body: problem+json
 * `errors[]` entries with a `pointer` and `detail` (the pointer's last part
 * names the field), or the older `fields: { <field>: <message> }`. Only string
 * entries are kept.
 */
function extractUpstreamFields(bodyText: string): Record<string, string> | null {
  const obj = parseJsonObject(bodyText);
  const out: Record<string, string> = {};
  const fields = obj?.['fields'];
  if (isObject(fields)) {
    for (const [k, v] of Object.entries(fields)) if (typeof v === 'string') out[k] = v;
  }
  const errors = obj?.['errors'];
  for (const entry of Array.isArray(errors) ? errors : []) {
    const parsed = ProblemErrorSchema.safeParse(entry);
    const field = parsed.success ? parsed.data.pointer?.split('/').pop() : undefined;
    if (parsed.success && field && parsed.data.detail) out[field] = parsed.data.detail;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Extracts the `message` from a JSON error body, without the `"<CODE>: "`
 * prefix that {@link extractUpstreamMessage} adds. Safe to show end users.
 */
function extractUpstreamMessageText(bodyText: string): string | null {
  const obj = parseJsonObject(bodyText);
  if (!obj) return null;
  const errField = obj['error'];
  return (
    stringField(obj, 'message') ??
    (isObject(errField) ? stringField(errField, 'message') : null) ??
    stringField(obj, 'detail')
  );
}

/**
 * Extracts a readable error string from a signalstack error body.
 *
 * Handles shapes like:
 *   { "error": "INVALID_ITEM_STATE", "message": "Invalid item_state: must be …" }
 *   { "statusCode": 400, "error": "Bad Request", "message": "body/x Invalid …" }
 *   { "error": { "message": "…" } }
 *
 * Returns `"<code>: <message>"` when both exist. Returns `null` for a
 * non-JSON body, such as a proxy error page: its text can echo participant
 * data, and the message reaches operator logs and errors.csv.
 */
function extractUpstreamMessage(bodyText: string): string | null {
  if (!bodyText) return null;
  const parsed = parseJsonObject(bodyText);
  if (!parsed) return null;
  const errField = parsed['error'];
  let errCode: string | null = null;
  if (typeof errField === 'string') errCode = errField;
  else if (isObject(errField)) errCode = stringField(errField, 'code');
  const messageText =
    stringField(parsed, 'message') ??
    (isObject(errField) ? stringField(errField, 'message') : null);
  if (errCode && messageText) return `${errCode}: ${messageText}`;
  if (messageText) return messageText;
  if (errCode) return errCode;
  return null;
}

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

/**
 * Default filename for the dashboard CSV export.
 *
 * Includes the status filter (or `all`) and the UTC date. The status is
 * sanitised so it cannot inject path separators or quotes into the
 * `Content-Disposition` header.
 */
function buildDefaultExportFilename(status: string | undefined): string {
  const sanitised = (status ?? 'all')
    .replace(/[^a-z0-9_]/gi, '_')
    .slice(0, MAX_FILENAME_STATUS_CHARS);
  const date = new Date().toISOString().slice(0, 10);
  return `aggregator-dashboard-${sanitised}-${date}.csv`;
}
