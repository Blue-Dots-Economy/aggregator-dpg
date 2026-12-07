/**
 * Per-IP minute limit and per-deployment daily cap for Mappls calls made by
 * the anonymous `/api/geo/place` route. Part of `apps/web`; server-only.
 *
 * Both are fixed-window counters in the web app's Redis. A Redis failure lets
 * the call through (logged), like the API's public-submit limiter, so a Redis
 * outage does not stop registration.
 *
 * @module apps/web/lib/geo/geo-budget.server
 */
import { errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';
import { logger } from '../logger';

/** The Redis commands the counters use (an ioredis client satisfies it). */
export interface CounterStore {
  incr(key: string): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

/** Why a call was not admitted, or `ok`. */
export type GeoBudgetVerdict = 'ok' | 'rate_limited' | 'cap_reached';

let warnedNoIp = false;

/** Test-only: re-arms the one-time warning about callers without a trusted IP. */
export function _resetGeoBudgetWarning(): void {
  warnedNoIp = false;
}

/** Logs once per process that callers without a trusted IP get no per-IP limit. */
function warnNoIpOnce(): void {
  if (warnedNoIp) return;
  warnedNoIp = true;
  logger.warn({
    operation: 'geo.admitGeoCall',
    status: 'skipped',
    reason: 'no trusted client IP; per-IP limit skipped, daily cap still applies',
  });
}

/** Adds one to `key`, setting its expiry when the window opens. */
async function bump(store: CounterStore, key: string, ttlSec: number): Promise<number> {
  const count = await store.incr(key);
  if (count === 1) await store.expire(key, ttlSec);
  return count;
}

/**
 * Counts one provider call against the caller's minute limit, then the daily cap.
 *
 * @param store - The Redis client.
 * @param ip - The caller's IP; without one only the daily cap applies.
 * @param limits - `perMinute` per IP, and `dailyCap` per UTC day when set (unset = no cap).
 * @param now - The current time.
 * @returns `ok`, `rate_limited` or `cap_reached`.
 */
export async function admitGeoCall(
  store: CounterStore,
  ip: string | undefined,
  limits: Readonly<{ perMinute: number; dailyCap?: number | undefined }>,
  now: Date = new Date(),
): Promise<GeoBudgetVerdict> {
  try {
    if (ip) {
      const minute = Math.floor(now.getTime() / 60_000);
      const perIp = await bump(store, `geo:rl:${ip}:${minute}`, 60);
      if (perIp > limits.perMinute) return 'rate_limited';
    } else {
      warnNoIpOnce();
    }
    if (limits.dailyCap === undefined) return 'ok';
    const day = now.toISOString().slice(0, 10);
    const total = await bump(store, `geo:cap:${day}`, 2 * 86_400);
    return total > limits.dailyCap ? 'cap_reached' : 'ok';
  } catch (err) {
    logger.warn({
      operation: 'geo.admitGeoCall',
      status: 'skipped',
      error: errorMessage(err),
      error_type: errorType(err),
    });
    return 'ok';
  }
}
