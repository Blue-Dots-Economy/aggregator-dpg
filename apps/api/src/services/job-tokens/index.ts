/**
 * Stores a coordinator's offline refresh token with a background job, so the
 * worker can call Signals as that coordinator (aggregator-dpg#1278).
 *
 * The portal BFF sends the session's offline refresh token in
 * `x-job-refresh-token` on a job-submit call. The token is stored only when it
 * belongs to the caller: an offline token (`typ: Offline`) of an allowed client
 * whose `sub` is the verified access token's subject. An owner acting as its
 * coordinator account sends no usable token (its login has no org), so its
 * jobs keep the service token (aggregator-dpg#1280).
 *
 * Anything else is logged and skipped: the job then runs on the service token,
 * as every job did before. Off entirely while `JOB_TOKEN_KEY` is unset.
 *
 * @module @aggregator-dpg/api
 */

import type { FastifyRequest } from 'fastify';
import {
  JOB_TOKEN_HEADER,
  OFFLINE_TOKEN_TYPE,
  readRefreshTokenClaims,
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

/** Why a job token was not stored. */
export type JobTokenSkipReason =
  | 'disabled'
  | 'missing'
  | 'acting'
  | 'malformed'
  | 'not_offline'
  | 'subject_mismatch'
  | 'client_not_allowed'
  | 'store_failed';

/** Outcome of {@link storeJobToken}. */
export type JobTokenOutcome = { stored: true } | { stored: false; reason: JobTokenSkipReason };

/**
 * Stores the request's offline refresh token under `key`, when it is usable.
 * Never throws: a token that cannot be stored leaves the job on the service
 * token, and the reason is logged.
 *
 * @param req - The job-submit request.
 * @param key - Redis key for the job (`bulkTokenKey` / `campaignTokenKey`).
 * @param submitter - The verified caller.
 */
export async function storeJobToken(
  req: FastifyRequest,
  key: string,
  submitter: JobSubmitter,
): Promise<JobTokenOutcome> {
  const target = getJobTokenStore();
  if (!target) return { stored: false, reason: 'disabled' };

  const checked = checkToken(req, submitter);
  if (!checked.ok) {
    req.log.warn({
      operation: 'jobToken.store',
      status: 'skipped',
      reason: checked.reason,
      message: 'job runs on the service token',
    });
    return { stored: false, reason: checked.reason };
  }

  const put = await target.put(key, checked.token, config.JOB_TOKEN_TTL_SECONDS);
  if (!put.success) {
    req.log.error({
      operation: 'jobToken.store',
      status: 'failure',
      code: put.error.code,
      message: 'job runs on the service token',
    });
    return { stored: false, reason: 'store_failed' };
  }
  req.log.info({ operation: 'jobToken.store', status: 'success' });
  return { stored: true };
}

type Checked =
  | { ok: true; token: { clientId: string; subject: string; refreshToken: string } }
  | { ok: false; reason: Exclude<JobTokenSkipReason, 'disabled' | 'store_failed'> };

/** Checks the header token belongs to the caller; see the module comment. */
function checkToken(req: FastifyRequest, submitter: JobSubmitter): Checked {
  const raw = req.headers[JOB_TOKEN_HEADER];
  const refreshToken = Array.isArray(raw) ? raw[0] : raw;
  if (!refreshToken) return { ok: false, reason: 'missing' };
  if (submitter.acting) return { ok: false, reason: 'acting' };
  const claims = readRefreshTokenClaims(refreshToken);
  if (!claims) return { ok: false, reason: 'malformed' };
  if (claims.typ !== OFFLINE_TOKEN_TYPE) return { ok: false, reason: 'not_offline' };
  if (claims.sub !== submitter.subject) return { ok: false, reason: 'subject_mismatch' };
  if (!allowedClients().includes(claims.azp)) return { ok: false, reason: 'client_not_allowed' };
  return { ok: true, token: { clientId: claims.azp, subject: claims.sub, refreshToken } };
}

/** `JOB_TOKEN_CLIENTS` as a list. */
function allowedClients(): string[] {
  return config.JOB_TOKEN_CLIENTS.split(',')
    .map((c) => c.trim())
    .filter(Boolean);
}
