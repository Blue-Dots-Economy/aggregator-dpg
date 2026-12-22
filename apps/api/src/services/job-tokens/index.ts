/**
 * Stores a coordinator's offline refresh token with a bulk upload, so the
 * worker can call Signals as that coordinator (aggregator-dpg#1278).
 *
 * The portal BFF sends the session's offline refresh token in
 * `x-job-refresh-token` when a bulk upload starts. The route checks it
 * ({@link checkJobToken}) before the upload changes state, and stores it
 * ({@link saveJobToken}) only after the state change succeeded, so a refused
 * start never leaves a token behind. A usable token is an offline token
 * (`typ: Offline`) of `JOB_TOKEN_CLIENT_ID` whose `sub` is the verified access
 * token's subject. An owner acting as its coordinator account sends no usable
 * token, so its uploads keep the service token.
 *
 * `JOB_TOKEN_REQUIRED` decides what happens without a usable token: refused
 * (true) or run on the service token with a warning naming the upload (false,
 * the rollout default). Off entirely while `JOB_TOKEN_KEY` is unset.
 *
 * Campaign jobs always use the service token: campaign routes accept only
 * campaign-manager tokens, which cannot carry a portal offline token.
 *
 * @module @aggregator-dpg/api
 */

import type { FastifyBaseLogger, FastifyRequest } from 'fastify';
import {
  JOB_TOKEN_HEADER,
  OFFLINE_TOKEN_TYPE,
  readRefreshTokenClaims,
  type JobToken,
  type JobTokenStoreBase,
} from '@aggregator-dpg/queue/job-token';
import { RedisJobTokenStore } from '@aggregator-dpg/queue/job-token/redis';
import { config } from '../../config.js';
import { getRedis } from '../redis/index.js';

let store: JobTokenStoreBase | null | undefined;

/** The job-token store, or `null` while `JOB_TOKEN_KEY` is unset. */
export function getJobTokenStore(): JobTokenStoreBase | null {
  if (store !== undefined) return store;
  // Validated at boot by the config schema.
  store = config.JOB_TOKEN_KEY
    ? new RedisJobTokenStore(getRedis(), Buffer.from(config.JOB_TOKEN_KEY, 'base64'))
    : null;
  return store;
}

/** Test helper: inject a store, `null` to turn the feature off, `undefined` to rebuild. */
export function _setJobTokenStore(s: JobTokenStoreBase | null | undefined): void {
  store = s;
}

/** Who submitted the job, from the verified access token. */
export interface JobSubmitter {
  /** Keycloak `sub` of the access token. */
  subject: string;
  /** Set when an owner acts as its coordinator account. */
  acting: boolean;
}

/** Why the request carries no usable job token. */
export type JobTokenRefusal =
  | 'disabled'
  | 'missing'
  | 'acting'
  | 'malformed'
  | 'not_offline'
  | 'subject_mismatch'
  | 'client_not_allowed';

/** Outcome of {@link checkJobToken}. */
export type JobTokenCheck = { ok: true; token: JobToken } | { ok: false; reason: JobTokenRefusal };

/** Outcome of {@link saveJobToken}. */
export type JobTokenSave =
  { stored: true } | { stored: false; reason: JobTokenRefusal | 'store_failed' };

/**
 * Whether a start without a usable token must be refused: `JOB_TOKEN_REQUIRED`
 * is on and the caller is not an owner acting as a coordinator (acting uploads
 * keep the service token until acting tokens are stored).
 */
export function jobTokenRequired(check: JobTokenCheck): boolean {
  return config.JOB_TOKEN_REQUIRED && !check.ok && check.reason !== 'acting';
}

/**
 * Checks the request's `x-job-refresh-token` belongs to the caller. Pure: no
 * storage call, so the route runs it before the upload changes state.
 *
 * @param req - The job-submit request.
 * @param submitter - The verified caller.
 */
export function checkJobToken(req: FastifyRequest, submitter: JobSubmitter): JobTokenCheck {
  if (!getJobTokenStore()) return { ok: false, reason: 'disabled' };
  const raw = req.headers[JOB_TOKEN_HEADER];
  const refreshToken = Array.isArray(raw) ? raw[0] : raw;
  if (!refreshToken) return { ok: false, reason: 'missing' };
  if (submitter.acting) return { ok: false, reason: 'acting' };
  const claims = readRefreshTokenClaims(refreshToken);
  if (!claims) return { ok: false, reason: 'malformed' };
  if (claims.typ !== OFFLINE_TOKEN_TYPE) return { ok: false, reason: 'not_offline' };
  if (claims.sub !== submitter.subject) return { ok: false, reason: 'subject_mismatch' };
  if (claims.azp !== config.JOB_TOKEN_CLIENT_ID) return { ok: false, reason: 'client_not_allowed' };
  return { ok: true, token: { clientId: claims.azp, subject: claims.sub, refreshToken } };
}

/**
 * Stores a checked token under `key` for the upload's Redis lifetime
 * (`BULK_UPLOAD_REDIS_TTL_SECONDS`); the worker deletes it when the job ends.
 * Without a usable token it deletes any token an earlier start left under
 * `key`, so the job never runs as a previous caller. Never throws.
 *
 * @param log - Request logger carrying the upload id.
 * @param key - Redis key for the job (`bulkTokenKey`).
 * @param check - Result of {@link checkJobToken}.
 */
export async function saveJobToken(
  log: FastifyBaseLogger,
  key: string,
  check: JobTokenCheck,
): Promise<JobTokenSave> {
  const target = getJobTokenStore();
  if (!target) return { stored: false, reason: 'disabled' };
  if (!check.ok) {
    await target.delete(key);
    log.warn({
      operation: 'jobToken.store',
      status: 'skipped',
      reason: check.reason,
      message: 'job runs on the service token',
    });
    return { stored: false, reason: check.reason };
  }
  const put = await target.put(key, check.token, config.BULK_UPLOAD_REDIS_TTL_SECONDS);
  if (!put.success) {
    log.error({
      operation: 'jobToken.store',
      status: 'failure',
      code: put.error.code,
      message: config.JOB_TOKEN_REQUIRED ? 'start refused' : 'job runs on the service token',
    });
    return { stored: false, reason: 'store_failed' };
  }
  log.info({ operation: 'jobToken.store', status: 'success' });
  return { stored: true };
}
