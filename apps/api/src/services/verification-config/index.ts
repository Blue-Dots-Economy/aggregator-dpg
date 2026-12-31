/**
 * Public surface and factory for the verification config store, in `@aggregator-dpg/api`.
 *
 * Returns one store per process: the Postgres store, behind the Redis cache
 * of the active-config lookup when `VERIFICATION_CONFIG_CACHE_TTL_SECONDS` is
 * above 0. Tests replace it
 * with `_setVerificationConfigStore`.
 */

import { config } from '../../config.js';
import { awaitReady, getFailFastRedis } from '../rate-limiter/index.js';
import { CachedVerificationConfigStore, type VerificationConfigCacheClient } from './cached.js';
import type {
  VerificationConfig,
  VerificationConfigStoreBase,
  VerificationConfigStoreResult,
  VerificationConfigType,
} from './interface.js';
import { PostgresVerificationConfigStore } from './postgres.js';

let instance: VerificationConfigStoreBase | null = null;

/** Returns the shared verification config store, created on the first call. */
export function getVerificationConfigStore(): VerificationConfigStoreBase {
  if (instance) return instance;
  const postgres = new PostgresVerificationConfigStore();
  instance =
    config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS > 0
      ? new CachedVerificationConfigStore(postgres, redisCacheClient(), {
          ttlSeconds: config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS,
          timeoutMs: config.VERIFICATION_CONFIG_CACHE_TIMEOUT_MS,
        })
      : postgres;
  return instance;
}

/**
 * The cache's Redis calls on the fail-fast connection.
 *
 * That connection does not queue commands while Redis is down, so a call
 * fails at once instead of waiting for a reconnect.
 */
function redisCacheClient(): VerificationConfigCacheClient {
  const ready = async () => {
    const redis = getFailFastRedis();
    await awaitReady(redis);
    return redis;
  };
  return {
    get: async (key) => (await ready()).get(key),
    set: async (key, value, ttlSeconds) => {
      await (await ready()).set(key, value, 'EX', ttlSeconds);
    },
    setIfAbsent: async (key, value) => {
      await (await ready()).set(key, value, 'NX');
    },
    incr: async (key) => (await ready()).incr(key),
  };
}

/**
 * Finds the active config of one type and scope, for the code that issues credentials.
 *
 * Goes through the shared store, so the result comes from the cache when it is on.
 *
 * @param configType - The config type.
 * @param profileType - The profile type id.
 * @param schemaVersion - The item schema version.
 * @returns The active config, or `null` when the scope has none.
 */
export async function findActiveVerificationConfig(
  configType: VerificationConfigType,
  profileType: string,
  schemaVersion: string,
): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
  return getVerificationConfigStore().findActive(configType, profileType, schemaVersion);
}

/**
 * Replaces the shared store. For tests only.
 *
 * @param store - The store to use, or `null` to go back to the default.
 */
export function _setVerificationConfigStore(store: VerificationConfigStoreBase | null): void {
  instance = store;
}

export {
  VerificationConfigStoreBase,
  DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
} from './interface.js';
export type {
  VerificationConfig,
  VerificationConfigAttribute,
  VerificationConfigStatus,
  VerificationConfigType,
  VerificationConfigFilter,
  VerificationConfigPage,
  CreateVerificationConfigInput,
  UpdateVerificationConfigPatch,
  VerificationConfigStoreError,
  VerificationConfigStoreErrorCode,
  VerificationConfigStoreResult,
} from './interface.js';
export {
  CachedVerificationConfigStore,
  type VerificationConfigCacheClient,
  type VerificationConfigCacheLogger,
  type VerificationConfigCacheOptions,
} from './cached.js';
export { InMemoryVerificationConfigStore } from './memory.js';
export { PostgresVerificationConfigStore } from './postgres.js';
export { VerificationConfigStoreFake, buildVerificationConfig } from './testing.js';
