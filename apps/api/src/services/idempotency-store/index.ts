/**
 * Process-wide idempotency-key store for the API (`@aggregator-dpg/api`).
 */

import { getFailFastRedis } from '../rate-limiter/index.js';
import type { IdempotencyStoreBase } from './interface.js';
import { RedisIdempotencyStore } from './redis.js';

let instance: IdempotencyStoreBase | null = null;

/** Returns the shared store, backed by the fail-fast Redis connection the rate limiter also uses. */
export function getIdempotencyStore(): IdempotencyStoreBase {
  instance ??= new RedisIdempotencyStore(getFailFastRedis);
  return instance;
}

/** Test helper; replaces the store (null restores the Redis default). */
export function _setIdempotencyStore(store: IdempotencyStoreBase | null): void {
  instance = store;
}
