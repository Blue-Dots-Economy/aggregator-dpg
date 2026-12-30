/**
 * Keycloak client-credentials token provider for bearer auth to Signals.
 *
 * Part of the signalstack-writer package. Used by `apps/api` and
 * `apps/worker` when they build {@link HttpSignalStackWriter}. Tokens are
 * cached in process and refreshed about 30s before expiry.
 */

import { z } from 'zod';
import { UpstreamError, toError } from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { SignalStackTokenProviderBase } from './interface.js';
import { readJsonBody, responseIssues } from './signals-responses.js';
import { isTimeout } from './thrown.js';

const REFRESH_LEAD_MS = 30_000;
const DEFAULT_TIMEOUT_MS = 10_000;

export interface KeycloakTokenProviderConfig {
  /** Keycloak base URL, e.g. `http://keycloak:8080`. No trailing slash. */
  baseUrl: string;
  /** Realm holding the service client. */
  realm: string;
  /**
   * Confidential client id. Must equal the aggregator's Signals
   * `organization.slug`; callers check this at boot.
   */
  clientId: string;
  clientSecret: string;
  /** Optional fetch override; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Per-attempt request timeout in ms. Default 10s. */
  timeoutMs?: number;
}

/** The fields of the OAuth token response that the providers read. */
const TokenResponseSchema = z.object({
  access_token: z.string(),
  expires_in: z.number(),
  /** Set on a refresh grant; Keycloak may return a new refresh token. */
  refresh_token: z.string().optional(),
});

type TokenResponse = z.output<typeof TokenResponseSchema>;

interface CachedToken {
  accessToken: string;
  expiresAt: number;
}

/** Builds the realm's token endpoint URL from a base URL with or without a trailing slash. */
function tokenEndpoint(baseUrl: string, realm: string): string {
  let base = baseUrl;
  while (base.endsWith('/')) base = base.slice(0, -1);
  return `${base}/realms/${realm}/protocol/openid-connect/token`;
}

/**
 * Posts one OAuth grant to the Keycloak token endpoint.
 *
 * A 4xx answer is `SIGNALSTACK_AUTH_FAILED` (or `invalidCode` when given), a
 * 5xx answer is `IDENTITY_PROVIDER_UNAVAILABLE`. The response body is logged
 * only by path and code, never by value: it can carry a token.
 */
async function postTokenGrant(
  tokenUrl: string,
  params: URLSearchParams,
  fetchImpl: typeof fetch,
  timeoutMs: number,
  invalidCode = 'SIGNALSTACK_AUTH_FAILED',
): Promise<Result<TokenResponse, BaseError>> {
  try {
    const res = await fetchImpl(tokenUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body: params.toString(),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      const text = await res.text().catch(() => '');
      // 5xx means Keycloak was unavailable, not that the credentials are wrong.
      const code = res.status >= 500 ? 'IDENTITY_PROVIDER_UNAVAILABLE' : invalidCode;
      return err(
        new UpstreamError(`signalstack token grant returned ${res.status}`, {
          code,
          details: { status: res.status, body: text.slice(0, 500) },
        }),
      );
    }

    const json = await readJsonBody(res, 'signalstack token grant');
    if (!json.success) return json;
    const parsed = TokenResponseSchema.safeParse(json.value);
    if (!parsed.success) {
      // Paths and codes only: the body can carry the access token.
      return err(
        new UpstreamError('signalstack token grant returned an unexpected payload', {
          code: 'SIGNALSTACK_BAD_RESPONSE',
          details: { issues: responseIssues(parsed.error) },
        }),
      );
    }
    return ok(parsed.data);
  } catch (e) {
    const cause = toError(e);
    const timedOut = isTimeout(e);
    return err(
      new UpstreamError(
        timedOut
          ? `signalstack token grant timed out after ${timeoutMs}ms`
          : `signalstack token grant transport failure: ${cause.message}`,
        { cause, code: timedOut ? 'SIGNALSTACK_TIMEOUT' : 'SIGNALSTACK_TRANSPORT_FAILED' },
      ),
    );
  }
}

export class KeycloakClientCredentialsTokenProvider extends SignalStackTokenProviderBase {
  private readonly tokenUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private cached: CachedToken | null = null;
  /**
   * The running token request, shared by concurrent callers so only one grant
   * is sent at a time. Cleared when it settles, so a failure is not cached.
   */
  private inFlight: Promise<Result<string, BaseError>> | null = null;

  constructor(config: KeycloakTokenProviderConfig) {
    super();
    if (!config.baseUrl) throw new Error('KeycloakClientCredentialsTokenProvider requires baseUrl');
    if (!config.realm) throw new Error('KeycloakClientCredentialsTokenProvider requires realm');
    if (!config.clientId)
      throw new Error('KeycloakClientCredentialsTokenProvider requires clientId');
    if (!config.clientSecret) {
      throw new Error('KeycloakClientCredentialsTokenProvider requires clientSecret');
    }
    this.tokenUrl = tokenEndpoint(config.baseUrl, config.realm);
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  override async getToken(): Promise<Result<string, BaseError>> {
    if (this.cached && Date.now() < this.cached.expiresAt - REFRESH_LEAD_MS) {
      return ok(this.cached.accessToken);
    }
    // Join an already-running mint instead of starting a second grant.
    if (this.inFlight) return this.inFlight;

    this.inFlight = this._mint().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /**
   * Discards the cached token so the next {@link getToken} call fetches a new one.
   *
   * Called by {@link HttpSignalStackWriter} when signals rejects a token with
   * 401, for example after a realm key rotation.
   */
  override invalidate(): void {
    this.cached = null;
  }

  /** Performs one client-credentials grant. Callers go through {@link getToken}. */
  private async _mint(): Promise<Result<string, BaseError>> {
    const params = new URLSearchParams();
    params.set('grant_type', 'client_credentials');
    params.set('client_id', this.clientId);
    params.set('client_secret', this.clientSecret);

    const granted = await postTokenGrant(this.tokenUrl, params, this.fetchImpl, this.timeoutMs);
    if (!granted.success) return granted;
    this.cached = {
      accessToken: granted.value.access_token,
      expiresAt: Date.now() + granted.value.expires_in * 1000,
    };
    return ok(this.cached.accessToken);
  }

  /** Test helper. Makes the next `getToken()` call skip the cache. */
  _resetCache(): void {
    this.cached = null;
  }
}

/** Settings for {@link KeycloakRefreshTokenProvider}. */
export interface KeycloakRefreshTokenProviderConfig {
  /** Keycloak base URL, e.g. `http://keycloak:8080`. No trailing slash needed. */
  baseUrl: string;
  /** Realm that issued the refresh token. */
  realm: string;
  /** The client the refresh token was issued to (the portal client). */
  clientId: string;
  clientSecret: string;
  /** The user's offline refresh token. */
  refreshToken: string;
  /** Optional fetch override; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Per-attempt request timeout in ms. Default 10s. */
  timeoutMs?: number;
  /**
   * Called with the new refresh token when Keycloak rotates it (realm
   * `revokeRefreshToken` on), so the owner can store it for other processes.
   * Awaited; a failure is the callee's to log.
   */
  onRotate?: (refreshToken: string) => Promise<void>;
}

/**
 * Error code when Keycloak refuses a user's refresh token: the offline
 * session was revoked (consent deleted, user disabled or deleted) or expired.
 * Not retryable; the job that holds the token fails.
 */
export const USER_TOKEN_REFUSED = 'USER_TOKEN_REFUSED';

/**
 * Access tokens for one user, minted from that user's offline refresh token.
 *
 * Used by the worker so a background job calls Signals as the coordinator who
 * started it (aggregator-dpg#1278). Each refresh keeps the user, the audience
 * and the org claim of the original login. When Keycloak returns a new
 * refresh token it replaces the old one in memory.
 *
 * A refused refresh token answers `err` with code {@link USER_TOKEN_REFUSED};
 * the provider never falls back to a service token.
 */
export class KeycloakRefreshTokenProvider extends SignalStackTokenProviderBase {
  private readonly tokenUrl: string;
  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;
  private refreshToken: string;
  private readonly onRotate: ((refreshToken: string) => Promise<void>) | undefined;
  private cached: CachedToken | null = null;
  /** Set once Keycloak refuses the refresh token; a refused token never works again. */
  private refusal: BaseError | null = null;
  /** The running refresh, shared by concurrent callers. Cleared when it settles. */
  private inFlight: Promise<Result<string, BaseError>> | null = null;

  constructor(config: KeycloakRefreshTokenProviderConfig) {
    super();
    if (!config.baseUrl) throw new Error('KeycloakRefreshTokenProvider requires baseUrl');
    if (!config.realm) throw new Error('KeycloakRefreshTokenProvider requires realm');
    if (!config.clientId) throw new Error('KeycloakRefreshTokenProvider requires clientId');
    if (!config.clientSecret) throw new Error('KeycloakRefreshTokenProvider requires clientSecret');
    if (!config.refreshToken) throw new Error('KeycloakRefreshTokenProvider requires refreshToken');
    this.tokenUrl = tokenEndpoint(config.baseUrl, config.realm);
    this.clientId = config.clientId;
    this.clientSecret = config.clientSecret;
    this.refreshToken = config.refreshToken;
    this.onRotate = config.onRotate;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  }

  override async getToken(): Promise<Result<string, BaseError>> {
    if (this.refusal) return err(this.refusal);
    if (this.cached && Date.now() < this.cached.expiresAt - REFRESH_LEAD_MS) {
      return ok(this.cached.accessToken);
    }
    if (this.inFlight) return this.inFlight;
    this.inFlight = this._refresh().finally(() => {
      this.inFlight = null;
    });
    return this.inFlight;
  }

  /** Discards the cached access token; the refresh token is kept. */
  override invalidate(): void {
    this.cached = null;
  }

  /** Performs one refresh grant. Callers go through {@link getToken}. */
  private async _refresh(): Promise<Result<string, BaseError>> {
    const params = new URLSearchParams();
    params.set('grant_type', 'refresh_token');
    params.set('client_id', this.clientId);
    params.set('client_secret', this.clientSecret);
    params.set('refresh_token', this.refreshToken);

    const granted = await postTokenGrant(
      this.tokenUrl,
      params,
      this.fetchImpl,
      this.timeoutMs,
      USER_TOKEN_REFUSED,
    );
    if (!granted.success) {
      if (granted.error.code !== USER_TOKEN_REFUSED) return granted;
      this.refusal = new UpstreamError(
        'the coordinator who started this job can no longer act in Signals: ' +
          'their offline access was revoked or has expired',
        { code: USER_TOKEN_REFUSED, cause: granted.error },
      );
      return err(this.refusal);
    }
    const rotated = granted.value.refresh_token;
    if (rotated && rotated !== this.refreshToken) {
      this.refreshToken = rotated;
      if (this.onRotate) await this.onRotate(rotated);
    }
    this.cached = {
      accessToken: granted.value.access_token,
      expiresAt: Date.now() + granted.value.expires_in * 1000,
    };
    return ok(this.cached.accessToken);
  }
}
