/**
 * The Signals writer a background job uses (aggregator-dpg#1278).
 *
 * When the api stored the submitting coordinator's offline token with the job,
 * the job calls Signals with that coordinator's access token, refreshed from
 * the offline token. Otherwise (no token stored, or JOB_TOKEN_KEY unset) it
 * uses the service writer, as every job did before.
 *
 * A stored token that cannot be read, or that Keycloak refuses, fails the job:
 * there is no fallback to the service token.
 *
 * @module @aggregator-dpg/worker
 */

import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import type { JobToken, JobTokenStoreBase } from '@aggregator-dpg/queue/job-token';
import { RedisJobTokenStore } from '@aggregator-dpg/queue/job-token/redis';
import type {
  SignalStackTokenProviderBase,
  SignalStackWriterBase,
} from '@aggregator-dpg/signalstack-writer/interface';
import { HttpSignalStackWriter } from '@aggregator-dpg/signalstack-writer/http';
import { KeycloakRefreshTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { config } from '../config.js';
import { getRedis } from './redis.js';
import { getSignalStackWriter } from './signalstack.js';

/** The writer for one job, and whose token it sends. */
export interface JobWriter {
  writer: SignalStackWriterBase;
  /** `coordinator`: the submitter's token; `service`: the service token. */
  as: 'coordinator' | 'service';
  /** Checks the token can be minted now; always ok for the service writer. */
  check(): Promise<Result<void, BaseError>>;
}

/**
 * Coordinator writers kept per job key, so a bulk upload's rows share one
 * access token instead of refreshing per row. Bounded: one entry per upload or
 * campaign in flight on this process.
 */
const MAX_CACHED_JOB_WRITERS = 100;

const cache = new Map<string, JobWriter>();
let store: JobTokenStoreBase | null | undefined;

/** The job-token store, or `null` while JOB_TOKEN_KEY is unset. */
function getStore(): JobTokenStoreBase | null {
  if (store !== undefined) return store;
  // Validated at boot (config schema and assertJobTokenConfig).
  store = config.JOB_TOKEN_KEY
    ? new RedisJobTokenStore(getRedis(), Buffer.from(config.JOB_TOKEN_KEY, 'base64'))
    : null;
  return store;
}

/** Builds a writer that sends the coordinator's refreshed access token. */
function coordinatorWriter(token: JobToken, baseUrl: string): JobWriter {
  const provider: SignalStackTokenProviderBase = new KeycloakRefreshTokenProvider({
    // Both checked at boot when JOB_TOKEN_KEY is set.
    baseUrl: config.KEYCLOAK_URL ?? '',
    realm: config.KEYCLOAK_REALM ?? '',
    clientId: token.clientId,
    clientSecret: config.JOB_TOKEN_CLIENT_SECRET ?? '',
    refreshToken: token.refreshToken,
  });
  return {
    writer: new HttpSignalStackWriter({
      baseUrl,
      tokenProvider: provider,
      timeoutMs: config.SIGNALSTACK_TIMEOUT_MS,
    }),
    as: 'coordinator',
    async check() {
      const minted = await provider.getToken();
      return minted.success ? ok(undefined) : minted;
    },
  };
}

/**
 * Returns the writer for the job whose token lives under `tokenKey`.
 *
 * @param tokenKey - `bulkTokenKey(uploadId)` or `campaignTokenKey(jobId)`.
 * @returns `null` when Signals is not configured; an error when a stored token
 *   cannot be read (the job must fail).
 */
export async function getJobWriter(tokenKey: string): Promise<Result<JobWriter | null, BaseError>> {
  const service = getSignalStackWriter();
  if (!service) return ok(null);
  const asService: JobWriter = { writer: service, as: 'service', check: async () => ok(undefined) };

  const target = getStore();
  if (!target) return ok(asService);

  const cached = cache.get(tokenKey);
  if (cached) return ok(cached);

  const token = await target.get(tokenKey);
  if (!token.success) return token;
  // A service writer exists only with a base URL; the check narrows the type.
  const baseUrl = config.SIGNALSTACK_BASE_URL;
  if (!token.value || !baseUrl) return ok(asService);

  const built = coordinatorWriter(token.value, baseUrl);
  if (cache.size >= MAX_CACHED_JOB_WRITERS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.set(tokenKey, built);
  return ok(built);
}

/**
 * Removes a finished job's token from the store and from this process's cache.
 * A failure is returned for the caller to log; the token's TTL still ends it.
 */
export async function forgetJobToken(tokenKey: string): Promise<Result<void, BaseError>> {
  cache.delete(tokenKey);
  const target = getStore();
  if (!target) return ok(undefined);
  return target.delete(tokenKey);
}

/** Test helper: inject a store (`null` = feature off, `undefined` = rebuild) and clear the cache. */
export function _setJobTokenStore(s: JobTokenStoreBase | null | undefined): void {
  store = s;
  cache.clear();
}
