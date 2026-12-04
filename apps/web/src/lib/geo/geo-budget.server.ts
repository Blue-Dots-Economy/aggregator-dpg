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
 * @param ip - The caller's IP; callers with no trusted IP share one bucket.
 * @param limits - `perMinute` per IP and `dailyCap` per UTC day.
 * @param now - The current time.
 * @returns `ok`, `rate_limited` or `cap_reached`.
 */
export async function admitGeoCall(
  store: CounterStore,
  ip: string | undefined,
  limits: Readonly<{ perMinute: number; dailyCap: number }>,
  now: Date = new Date(),
): Promise<GeoBudgetVerdict> {
  try {
    const minute = Math.floor(now.getTime() / 60_000);
    const perIp = await bump(store, `geo:rl:${ip ?? 'unknown'}:${minute}`, 60);
    if (perIp > limits.perMinute) return 'rate_limited';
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
