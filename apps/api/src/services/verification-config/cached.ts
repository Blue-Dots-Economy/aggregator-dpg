/**
 * Caching verification config store, in `@aggregator-dpg/api`.
 *
 * Wraps another store and keeps the results of `findActive` in Redis, so
 * every API replica shares them. `findActive` is the lookup the code that
 * issues credentials makes. `list` and `read` serve the admin console and go
 * straight to the wrapped store, so the console always gets the stored
 * version to send back as `If-Match`.
 *
 * Each key carries a generation number that is also held in Redis. A
 * successful `create`, `update` or `retire` increases the generation, so
 * entries written before it are not read again and expire by their time
 * limit. When Redis has no generation, it is set to the current time in
 * milliseconds, so it is above every generation used before the key was lost.
 *
 * Keys:
 *   verification-configs:generation
 *   verification-configs:{generation}:active:{type}:{profile type}:{schema version}
 *
 * The cache never fails a call. When Redis fails or is slow, the lookup goes
 * to the wrapped store and writes still succeed.
 */

import { z } from 'zod';
import { errorMessage } from '@aggregator-dpg/shared-primitives/errors';
import {
  VERIFICATION_CONFIG_STATUSES,
  VERIFICATION_CONFIG_TYPES,
} from '@aggregator-dpg/network-config/verification-config';
import { logger } from '../../logger.js';
import {
  VerificationConfigStoreBase,
  type CreateVerificationConfigInput,
  type UpdateVerificationConfigPatch,
  type VerificationConfig,
  type VerificationConfigFilter,
  type VerificationConfigPage,
  type VerificationConfigStoreResult,
  type VerificationConfigType,
} from './interface.js';

/** First segment of every key this cache writes. */
const KEY_PREFIX = 'verification-configs';

/** Key of the generation counter. It has no time limit. */
const GENERATION_KEY = `${KEY_PREFIX}:generation`;

/** The Redis calls the cache makes. */
export interface VerificationConfigCacheClient {
  /** Returns the value of a key, or `null` when the key is not set. */
  get(key: string): Promise<string | null>;
  /** Sets a key that expires after `ttlSeconds`. */
  set(key: string, value: string, ttlSeconds: number): Promise<void>;
  /** Sets a key with no time limit, only when the key is not set. */
  setIfAbsent(key: string, value: string): Promise<void>;
  /** Adds one to a counter and returns the new value. A missing key counts as 0. */
  incr(key: string): Promise<number>;
}

/** The log calls the cache makes. */
export interface VerificationConfigCacheLogger {
  warn(fields: Record<string, unknown>): void;
  error(fields: Record<string, unknown>): void;
}

/** Settings of {@link CachedVerificationConfigStore}. */
export interface VerificationConfigCacheOptions {
  /** How long a cached lookup is kept, in seconds. `0` turns the cache off. */
  ttlSeconds: number;
  /** Longest wait for one Redis call, in milliseconds. After it the lookup goes to the wrapped store. */
  timeoutMs: number;
  /** Where warnings and errors go; default the API logger. */
  log?: VerificationConfigCacheLogger;
  /** Clock in epoch milliseconds, used to set a missing generation; default `Date.now`. */
  now?: () => number;
}

const isoDate = z.iso.datetime().transform((text) => new Date(text));

/** A cached config: the record as JSON, with dates as ISO strings. */
const CachedConfigSchema: z.ZodType<VerificationConfig> = z.strictObject({
  id: z.string().min(1),
  configType: z.enum(VERIFICATION_CONFIG_TYPES),
  profileType: z.string(),
  schemaVersion: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  attributes: z.array(z.strictObject({ key: z.string(), required: z.boolean() })),
  attributesHash: z.string(),
  settings: z.record(z.string(), z.unknown()),
  status: z.enum(VERIFICATION_CONFIG_STATUSES),
  version: z.number().int().min(1),
  createdAt: isoDate,
  updatedAt: isoDate,
  createdBy: z.string(),
  updatedBy: z.string(),
  retiredAt: isoDate.nullable(),
  retiredBy: z.string().nullable(),
});

/** Thrown inside this module when a Redis call takes longer than the timeout. */
class CacheTimeoutError extends Error {
  constructor(timeoutMs: number) {
    super(`redis call exceeded ${timeoutMs} ms`);
    this.name = 'CacheTimeoutError';
  }
}

/** Writes free text as one key segment that holds no `:`. */
function segment(value: string): string {
  return Buffer.from(value, 'utf8').toString('base64url');
}

/** A {@link VerificationConfigStoreBase} that caches the active-config lookup of another store in Redis. */
export class CachedVerificationConfigStore extends VerificationConfigStoreBase {
  private readonly ttlSeconds: number;
  private readonly timeoutMs: number;
  private readonly log: VerificationConfigCacheLogger;
  private readonly now: () => number;

  /**
   * @param inner - The store that holds the configs.
   * @param redis - The Redis calls to cache with.
   * @param options - Time limit, call timeout and logger.
   */
  constructor(
    private readonly inner: VerificationConfigStoreBase,
    private readonly redis: VerificationConfigCacheClient,
    options: VerificationConfigCacheOptions,
  ) {
    super();
    this.ttlSeconds = options.ttlSeconds;
    this.timeoutMs = options.timeoutMs;
    this.log = options.log ?? logger;
    this.now = options.now ?? Date.now;
  }

  override async list(
    filter: VerificationConfigFilter,
  ): Promise<VerificationConfigStoreResult<VerificationConfigPage>> {
    return this.inner.list(filter);
  }

  override async create(
    input: CreateVerificationConfigInput,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const result = await this.inner.create(input, actorUserId);
    if (result.ok) await this.invalidate('create', result.value.id);
    return result;
  }

  override async read(
    id: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    return this.inner.read(id);
  }

  override async update(
    id: string,
    patch: UpdateVerificationConfigPatch,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const result = await this.inner.update(id, patch, expectedVersion, actorUserId);
    if (result.ok) await this.invalidate('update', id);
    return result;
  }

  override async retire(
    id: string,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const result = await this.inner.retire(id, expectedVersion, actorUserId);
    if (result.ok) await this.invalidate('retire', id);
    return result;
  }

  /**
   * Returns the cached active config of a scope, or reads it from the wrapped store and caches it.
   *
   * "No active config" and an error result are not cached. At most one warning is logged per call.
   */
  override async findActive(
    configType: VerificationConfigType,
    profileType: string,
    schemaVersion: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    const load = () => this.inner.findActive(configType, profileType, schemaVersion);
    if (this.ttlSeconds === 0) return load();

    let warned = false;
    const warn = (error: string): void => {
      if (warned) return;
      warned = true;
      this.log.warn({ operation: 'verificationConfigCache.read', status: 'failure', error });
    };

    let key: string | null = null;
    try {
      const scope = `${configType}:${segment(profileType)}:${segment(schemaVersion)}`;
      key = `${KEY_PREFIX}:${await this.generation()}:active:${scope}`;
      const raw = await this.withTimeout(this.redis.get(key));
      if (raw !== null) {
        const parsed = CachedConfigSchema.safeParse(parseJson(raw));
        if (parsed.success) return { ok: true, value: parsed.data };
        warn('cache_value_invalid');
      }
    } catch (e) {
      warn(errorMessage(e));
      key = null;
    }

    const result = await load();
    if (key !== null && result.ok && result.value !== null) {
      try {
        await this.withTimeout(this.redis.set(key, JSON.stringify(result.value), this.ttlSeconds));
      } catch (e) {
        warn(errorMessage(e));
      }
    }
    return result;
  }

  /**
   * Sets the generation to the current time in milliseconds when Redis has none.
   *
   * Redis keeps the first value when several callers do this at once.
   */
  private async seedGeneration(): Promise<void> {
    await this.withTimeout(this.redis.setIfAbsent(GENERATION_KEY, String(this.now())));
  }

  /**
   * Reads the generation counter, setting it first when it is missing.
   *
   * @throws {Error} When Redis fails, or holds a value that is not a whole number.
   */
  private async generation(): Promise<number> {
    let raw = await this.withTimeout(this.redis.get(GENERATION_KEY));
    if (raw === null) {
      await this.seedGeneration();
      raw = await this.withTimeout(this.redis.get(GENERATION_KEY));
    }
    const value = Number(raw);
    if (raw === null || !Number.isSafeInteger(value) || value < 0) {
      throw new Error('generation is not a number');
    }
    return value;
  }

  /** Increases the generation after a write. A failure is logged and the write stands. */
  private async invalidate(write: string, configId: string): Promise<void> {
    if (this.ttlSeconds === 0) return;
    try {
      // A counter that restarted at 1 could reach a generation that still has entries.
      await this.seedGeneration();
      await this.withTimeout(this.redis.incr(GENERATION_KEY));
    } catch (e) {
      this.log.error({
        operation: 'verificationConfigCache.invalidate',
        status: 'failure',
        error: errorMessage(e),
        write,
        config_id: configId,
        stale_for_seconds: this.ttlSeconds,
      });
    }
  }

  /**
   * Waits for a Redis call, up to the timeout.
   *
   * @throws {CacheTimeoutError} When the call does not settle in time.
   */
  private async withTimeout<T>(call: Promise<T>): Promise<T> {
    let timer: NodeJS.Timeout | undefined;
    const timeout = new Promise<never>((_resolve, reject) => {
      timer = setTimeout(() => reject(new CacheTimeoutError(this.timeoutMs)), this.timeoutMs);
    });
    try {
      return await Promise.race([call, timeout]);
    } finally {
      clearTimeout(timer);
    }
  }
}

/** Parses JSON text; text that is not JSON gives `undefined`, which no cached schema accepts. */
function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    // The caller reports the value as invalid and reads from the store.
    return undefined;
  }
}
