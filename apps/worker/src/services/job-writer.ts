/**
 * The Signals writer a background job uses (aggregator-dpg#1278).
 *
 * When the api stored the submitting coordinator's offline token with a bulk
 * upload, the job calls Signals with that coordinator's access token,
 * refreshed from the offline token. With no token stored it uses the service
 * writer, unless JOB_TOKEN_REQUIRED is set: then the job fails with
 * `JOB_TOKEN_MISSING`. JOB_TOKEN_KEY unset: always the service writer.
 *
 * A stored token that cannot be read, or that Keycloak refuses, fails the job:
 * there is no fallback to the service token. A refused token stays refused in
 * this process, so the remaining rows fail at once with the same reason. A
 * refresh token Keycloak rotates is written back, so other worker processes
 * use the new one.
 *
 * @module @aggregator-dpg/worker
 */

import { createHash } from 'node:crypto';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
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
import { logger } from '../logger.js';
import { getSignalStackWriter } from './signalstack.js';

/** Error code when JOB_TOKEN_REQUIRED is on and a job has no stored token. */
export const JOB_TOKEN_MISSING = 'JOB_TOKEN_MISSING';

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
 * access token instead of refreshing per row. Bounded: one entry per upload
 * in flight on this process.
 */
const MAX_CACHED_JOB_WRITERS = 100;

/**
 * A cached writer unused this long is dropped, with the decrypted token it
 * holds. Rows of one upload run back to back, well inside it.
 */
const JOB_WRITER_IDLE_MS = 10 * 60 * 1000;

/**
 * A cached writer, with the stored refresh token it was built from (as a
 * SHA-256 fingerprint). The store is read on every call: a different stored
 * token (the upload was started again, maybe on another worker) builds a new
 * writer instead of reusing an old or refused one.
 */
interface CachedWriter {
  entry: JobWriter;
  usedAt: number;
  version: string;
}

const cache = new Map<string, CachedWriter>();

/** Fingerprint of a refresh token, so the cache never holds a second copy. */
function versionOf(refreshToken: string): string {
  return createHash('sha256').update(refreshToken).digest('base64url');
}

/** Drops cached writers idle longer than {@link JOB_WRITER_IDLE_MS}. */
function sweepIdle(now: number): void {
  for (const [key, cached] of cache) {
    if (now - cached.usedAt > JOB_WRITER_IDLE_MS) cache.delete(key);
  }
}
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
function coordinatorWriter(
  target: JobTokenStoreBase,
  tokenKey: string,
  token: JobToken,
  baseUrl: string,
): JobWriter {
  const provider: SignalStackTokenProviderBase = new KeycloakRefreshTokenProvider({
    // Both checked at boot when JOB_TOKEN_KEY is set.
    baseUrl: config.KEYCLOAK_URL ?? '',
    realm: config.KEYCLOAK_REALM ?? '',
    clientId: token.clientId,
    clientSecret: config.JOB_TOKEN_CLIENT_SECRET ?? '',
    refreshToken: token.refreshToken,
    onRotate: async (refreshToken) => {
      // Only while the key exists: a job that ended keeps no token.
      const put = await target.replace(
        tokenKey,
        { ...token, refreshToken },
        config.BULK_UPLOAD_REDIS_TTL_SECONDS,
      );
      if (!put.success) {
        logger.warn({
          operation: 'jobToken.rotate',
          status: 'failure',
          token_key: tokenKey,
          code: put.error.code,
        });
        return;
      }
      // The stored token is now the rotated one; this writer stays current.
      const cached = cache.get(tokenKey);
      if (put.value && cached) cached.version = versionOf(refreshToken);
    },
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
 * @param tokenKey - `bulkTokenKey(uploadId)`.
 * @returns `null` when Signals is not configured; an error when a stored token
 *   cannot be read, or none is stored while JOB_TOKEN_REQUIRED is on (the job
 *   must fail).
 */
export async function getJobWriter(tokenKey: string): Promise<Result<JobWriter | null, BaseError>> {
  const service = getSignalStackWriter();
  if (!service) return ok(null);
  const asService: JobWriter = { writer: service, as: 'service', check: async () => ok(undefined) };

  const target = getStore();
  if (!target) return ok(asService);

  const now = Date.now();
  sweepIdle(now);
  const token = await target.get(tokenKey);
  if (!token.success) return token;
  if (!token.value) {
    cache.delete(tokenKey);
    if (!config.JOB_TOKEN_REQUIRED) return ok(asService);
    return err(
      new UpstreamError('no coordinator token was stored with this job', {
        code: JOB_TOKEN_MISSING,
      }),
    );
  }
  // A service writer exists only with a base URL; the check narrows the type.
  const baseUrl = config.SIGNALSTACK_BASE_URL;
  if (!baseUrl) return ok(asService);

  const version = versionOf(token.value.refreshToken);
  const cached = cache.get(tokenKey);
  if (cached?.version === version) {
    cached.usedAt = now;
    return ok(cached.entry);
  }
  const built = coordinatorWriter(target, tokenKey, token.value, baseUrl);
  if (cache.size >= MAX_CACHED_JOB_WRITERS) {
    const oldest = cache.keys().next().value;
    if (oldest !== undefined) cache.delete(oldest);
  }
  cache.delete(tokenKey);
  cache.set(tokenKey, { entry: built, usedAt: now, version });
  return ok(built);
}

/**
 * Removes a finished job's token from the store and drops this process's
 * cached writer (and the decrypted token in it).
 * A failure is returned for the caller to log; the token's TTL still ends it.
 */
export async function forgetJobToken(tokenKey: string): Promise<Result<void, BaseError>> {
  dropCachedJobWriter(tokenKey);
  const target = getStore();
  if (!target) return ok(undefined);
  return target.delete(tokenKey);
}

/**
 * Drops this process's cached writer for a job, with the decrypted token in
 * it. For a job whose stored token was already deleted with its other keys.
 */
export function dropCachedJobWriter(tokenKey: string): void {
  cache.delete(tokenKey);
}

/** Test helper: inject a store (`null` = feature off, `undefined` = rebuild) and clear the cache. */
export function _setJobTokenStore(s: JobTokenStoreBase | null | undefined): void {
  store = s;
  cache.clear();
}
