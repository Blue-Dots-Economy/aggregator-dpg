/**
 * Unit tests for the caching verification config store (`@aggregator-dpg/api`),
 * over the in-memory store and a fake cache client.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CachedVerificationConfigStore,
  type VerificationConfigCacheClient,
  type VerificationConfigCacheLogger,
} from '../cached.js';
import { VerificationConfigStoreFake, buildVerificationConfig } from '../testing.js';
import {
  _setVerificationConfigStore,
  findActiveVerificationConfig,
  type VerificationConfigFilter,
} from '../index.js';
import { verificationConfigStoreContract } from './contract.js';

const ADMIN = '00000000-0000-4000-8000-00000000ad01';
const ID = '00000000-0000-4000-8000-0000000000c1';
const OTHER_ID = '00000000-0000-4000-8000-0000000000c2';
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';
const TTL_SECONDS = 300;
const TIMEOUT_MS = 250;
const GENERATION_KEY = 'verification-configs:generation';
/** The fixed clock of the tests, in epoch milliseconds. A lost generation key is seeded from it. */
const NOW_MS = 1_800_000_000_000;

/** The parts of Redis the cache uses, kept in maps, with switches to make a call fail or hang. */
class FakeCacheClient implements VerificationConfigCacheClient {
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();
  failGet: Error | null = null;
  failSet: Error | null = null;
  failIncr: Error | null = null;
  hang = false;
  calls = 0;

  private async gate(failure: Error | null): Promise<void> {
    this.calls += 1;
    if (this.hang) await new Promise<never>(() => undefined);
    if (failure) throw failure;
  }

  async get(key: string): Promise<string | null> {
    await this.gate(this.failGet);
    return this.values.get(key) ?? null;
  }

  async set(key: string, value: string, ttlSeconds: number): Promise<void> {
    await this.gate(this.failSet);
    this.values.set(key, value);
    this.ttls.set(key, ttlSeconds);
  }

  async setIfAbsent(key: string, value: string): Promise<void> {
    await this.gate(this.failSet);
    if (!this.values.has(key)) this.values.set(key, value);
  }

  async incr(key: string): Promise<number> {
    await this.gate(this.failIncr);
    const next = Number(this.values.get(key) ?? '0') + 1;
    this.values.set(key, String(next));
    return next;
  }

  /** The cached keys that hold a record or a page, without the generation counter. */
  entryKeys(): string[] {
    return [...this.values.keys()].filter((key) => key !== GENERATION_KEY);
  }
}

const ACTIVE_FILTER: VerificationConfigFilter = { status: 'active', limit: 20 };

function setup(options: { ttlSeconds?: number; timeoutMs?: number } = {}) {
  const inner = new VerificationConfigStoreFake();
  inner.seed([buildVerificationConfig({ id: ID })]);
  const redis = new FakeCacheClient();
  const log = { warn: vi.fn(), error: vi.fn() } satisfies VerificationConfigCacheLogger;
  const store = new CachedVerificationConfigStore(inner, redis, {
    ttlSeconds: options.ttlSeconds ?? TTL_SECONDS,
    timeoutMs: options.timeoutMs ?? TIMEOUT_MS,
    now: () => NOW_MS,
    log,
  });
  return { inner, redis, log, store };
}

verificationConfigStoreContract(
  'cached over in-memory',
  async () =>
    new CachedVerificationConfigStore(new VerificationConfigStoreFake(), new FakeCacheClient(), {
      ttlSeconds: TTL_SECONDS,
      timeoutMs: TIMEOUT_MS,
    }),
);

describe('CachedVerificationConfigStore', () => {
  describe('read', () => {
    it('serves the second read from the cache, with dates restored', async () => {
      const { inner, store } = setup();
      const read = vi.spyOn(inner, 'read');

      const first = await store.read(ID);
      const second = await store.read(ID);

      expect(read).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(second).toEqual({ ok: true, value: buildVerificationConfig({ id: ID }) });
      expect(second.ok && second.value?.createdAt).toBeInstanceOf(Date);
    });

    it('stores the record under the generation and id, with the time limit', async () => {
      const { redis, store } = setup();
      await store.read(ID);
      expect(redis.entryKeys()).toEqual([`verification-configs:${NOW_MS}:read:${ID}`]);
      expect(redis.ttls.get(`verification-configs:${NOW_MS}:read:${ID}`)).toBe(TTL_SECONDS);
    });

    it('does not cache a config that is not found', async () => {
      const { inner, redis, store } = setup();
      const read = vi.spyOn(inner, 'read');

      expect(await store.read(MISSING_ID)).toEqual({ ok: true, value: null });
      expect(await store.read(MISSING_ID)).toEqual({ ok: true, value: null });

      expect(read).toHaveBeenCalledTimes(2);
      expect(redis.entryKeys()).toEqual([]);
    });

    it('does not cache an error result', async () => {
      const { inner, redis, store } = setup();
      const failure = {
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'forced' },
      } as const;
      const read = vi.spyOn(inner, 'read').mockResolvedValue(failure);

      expect(await store.read(ID)).toEqual(failure);
      expect(await store.read(ID)).toEqual(failure);

      expect(read).toHaveBeenCalledTimes(2);
      expect(redis.entryKeys()).toEqual([]);
    });

    it('does not use the cache for an id that is not a uuid', async () => {
      const { redis, store } = setup();
      expect(await store.read('x:list:y')).toEqual({ ok: true, value: null });
      expect(redis.calls).toBe(0);
    });

    it('treats a value that does not parse as a miss and logs a warning', async () => {
      const { inner, redis, log, store } = setup();
      const read = vi.spyOn(inner, 'read');
      redis.values.set(`verification-configs:${NOW_MS}:read:${ID}`, '{"id":42}');

      const result = await store.read(ID);

      expect(result).toEqual({ ok: true, value: buildVerificationConfig({ id: ID }) });
      expect(read).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigCache.read',
          status: 'failure',
          error: 'cache_value_invalid',
        }),
      );
      // The good value replaces the bad one.
      await store.read(ID);
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('treats a value that is not JSON as a miss', async () => {
      const { inner, redis, log, store } = setup();
      const read = vi.spyOn(inner, 'read');
      redis.values.set(`verification-configs:${NOW_MS}:read:${ID}`, 'not json');

      expect((await store.read(ID)).ok).toBe(true);
      expect(read).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });
  });

  describe('list', () => {
    it('serves the same filter from the cache', async () => {
      const { inner, store } = setup();
      const list = vi.spyOn(inner, 'list');

      const first = await store.list(ACTIVE_FILTER);
      const second = await store.list({ limit: 20, status: 'active', cursor: undefined });

      expect(list).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(second.ok && second.value.items[0]?.updatedAt).toBeInstanceOf(Date);
    });

    it('misses for a different filter', async () => {
      const { inner, redis, store } = setup();
      const list = vi.spyOn(inner, 'list');

      await store.list(ACTIVE_FILTER);
      await store.list({ ...ACTIVE_FILTER, status: 'all' });
      await store.list({ ...ACTIVE_FILTER, profileType: 'seeker' });
      await store.list({ ...ACTIVE_FILTER, limit: 5 });

      expect(list).toHaveBeenCalledTimes(4);
      expect(redis.entryKeys()).toHaveLength(4);
      for (const key of redis.entryKeys()) {
        expect(key).toMatch(new RegExp(`^verification-configs:${NOW_MS}:list:[0-9a-f]{64}$`));
        expect(redis.ttls.get(key)).toBe(TTL_SECONDS);
      }
    });

    it('does not cache a bad cursor', async () => {
      const { redis, store } = setup();
      const result = await store.list({ ...ACTIVE_FILTER, cursor: 'nope' });
      expect(result.ok === false && result.error.code).toBe('INVALID_CURSOR');
      expect(redis.entryKeys()).toEqual([]);
    });
  });

  describe('findActive', () => {
    it('serves the second lookup from the cache', async () => {
      const { inner, redis, store } = setup();
      const findActive = vi.spyOn(inner, 'findActive');

      const first = await store.findActive('vc', 'seeker', 'profile_1.0');
      const second = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(findActive).toHaveBeenCalledTimes(1);
      expect(second).toEqual(first);
      expect(second.ok && second.value?.id).toBe(ID);
      const [key] = redis.entryKeys();
      expect(key).toMatch(new RegExp(`^verification-configs:${NOW_MS}:active:vc:[^:]+:[^:]+$`));
      expect(redis.ttls.get(key ?? '')).toBe(TTL_SECONDS);
    });

    it('does not cache a scope with no active config', async () => {
      const { inner, redis, store } = setup();
      const findActive = vi.spyOn(inner, 'findActive');

      await store.findActive('vc', 'provider', 'profile_1.0');
      await store.findActive('vc', 'provider', 'profile_1.0');

      expect(findActive).toHaveBeenCalledTimes(2);
      expect(redis.entryKeys()).toEqual([]);
    });

    it('keeps two scopes apart when their names hold key separators', async () => {
      const { redis, store, inner } = setup();
      inner.seed([
        buildVerificationConfig({ id: ID, profileType: 'a:b', schemaVersion: 'c' }),
        buildVerificationConfig({ id: OTHER_ID, profileType: 'a', schemaVersion: 'b:c' }),
      ]);

      const first = await store.findActive('vc', 'a:b', 'c');
      const second = await store.findActive('vc', 'a', 'b:c');

      expect(first.ok && first.value?.id).toBe(ID);
      expect(second.ok && second.value?.id).toBe(OTHER_ID);
      expect(redis.entryKeys()).toHaveLength(2);
    });
  });

  describe('after a write', () => {
    /** Fills the read, list and active entries and returns spies on the inner reads. */
    async function warm(ctx: ReturnType<typeof setup>) {
      await ctx.store.read(ID);
      await ctx.store.list(ACTIVE_FILTER);
      await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      return {
        read: vi.spyOn(ctx.inner, 'read'),
        list: vi.spyOn(ctx.inner, 'list'),
        findActive: vi.spyOn(ctx.inner, 'findActive'),
      };
    }

    /** Reads all three again and checks each one reached the inner store. */
    async function expectAllMiss(
      ctx: ReturnType<typeof setup>,
      spies: Awaited<ReturnType<typeof warm>>,
    ) {
      await ctx.store.read(ID);
      await ctx.store.list(ACTIVE_FILTER);
      await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      expect(spies.read).toHaveBeenCalledTimes(1);
      expect(spies.list).toHaveBeenCalledTimes(1);
      expect(spies.findActive).toHaveBeenCalledTimes(1);
    }

    it('create clears read, list and active entries', async () => {
      const ctx = setup();
      const spies = await warm(ctx);

      const created = await ctx.store.create(
        {
          configType: 'vc',
          profileType: 'provider',
          schemaVersion: 'profile_1.0',
          name: 'Provider credential',
          description: null,
          attributes: [{ key: 'name', required: true }],
          attributesHash: 'b'.repeat(64),
          settings: {},
        },
        ADMIN,
      );

      expect(created.ok).toBe(true);
      expect(ctx.redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS + 1));
      await expectAllMiss(ctx, spies);
      const listed = await ctx.store.list(ACTIVE_FILTER);
      expect(listed.ok && listed.value.items).toHaveLength(2);
    });

    it('update clears read, list and active entries', async () => {
      const ctx = setup();
      const spies = await warm(ctx);

      const updated = await ctx.store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(updated.ok && updated.value.version).toBe(2);
      await expectAllMiss(ctx, spies);
      const read = await ctx.store.read(ID);
      expect(read.ok && read.value?.name).toBe('Renamed');
    });

    it('retire clears read, list and active entries', async () => {
      const ctx = setup();
      const spies = await warm(ctx);

      const retired = await ctx.store.retire(ID, 1, ADMIN);

      expect(retired.ok && retired.value.status).toBe('retired');
      await expectAllMiss(ctx, spies);
      const active = await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      expect(active).toEqual({ ok: true, value: null });
    });

    it('a failed write does not clear the cache', async () => {
      const ctx = setup();
      await warm(ctx);

      const stale = await ctx.store.update(ID, { name: 'Renamed' }, 7, ADMIN);

      expect(stale.ok === false && stale.error.code).toBe('VERSION_MISMATCH');
      expect(ctx.redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS));
    });

    it('checks the expected version against the inner store, not a cached record', async () => {
      const ctx = setup();
      await ctx.store.read(ID);
      // Another replica changed the config and its clear did not reach this cache.
      await ctx.inner.update(ID, { name: 'Changed elsewhere' }, 1, ADMIN);

      const cached = await ctx.store.read(ID);
      expect(cached.ok && cached.value?.version).toBe(1);
      const stale = await ctx.store.update(ID, { name: 'Mine' }, 1, ADMIN);
      expect(stale.ok === false && stale.error.code).toBe('VERSION_MISMATCH');
      const retire = await ctx.store.retire(ID, 1, ADMIN);
      expect(retire.ok === false && retire.error.code).toBe('VERSION_MISMATCH');
    });

    it('still succeeds and logs an error when the clear fails', async () => {
      const ctx = setup();
      ctx.redis.failIncr = new Error('redis down');

      const updated = await ctx.store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(updated.ok && updated.value.name).toBe('Renamed');
      expect(ctx.log.error).toHaveBeenCalledTimes(1);
      expect(ctx.log.error).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigCache.invalidate',
          status: 'failure',
          error: 'redis down',
          write: 'update',
        }),
      );
    });
  });

  describe('readFresh', () => {
    it('reads the inner store and leaves the cache alone', async () => {
      const { inner, redis, store } = setup();
      await store.read(ID);
      await inner.update(ID, { name: 'Changed elsewhere' }, 1, ADMIN);
      const calls = redis.calls;

      const cached = await store.read(ID);
      const fresh = await store.readFresh(ID);

      expect(cached.ok && cached.value?.version).toBe(1);
      expect(fresh.ok && fresh.value).toMatchObject({ name: 'Changed elsewhere', version: 2 });
      // Only the cached read reached Redis.
      expect(redis.calls).toBe(calls + 2);
    });

    it('works while Redis does not answer', async () => {
      const { redis, log, store } = setup();
      redis.hang = true;
      const fresh = await store.readFresh(ID);
      expect(fresh.ok && fresh.value?.id).toBe(ID);
      expect(redis.calls).toBe(0);
      expect(log.warn).not.toHaveBeenCalled();
    });
  });

  describe('the generation key', () => {
    it('is seeded once from the clock when it is missing', async () => {
      const { redis, store } = setup();
      expect(redis.values.has(GENERATION_KEY)).toBe(false);

      await store.read(ID);
      await store.read(ID);
      await store.list(ACTIVE_FILTER);

      expect(redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS));
    });

    it('gives two stores that start together the same generation', async () => {
      const inner = new VerificationConfigStoreFake();
      inner.seed([buildVerificationConfig({ id: ID })]);
      const redis = new FakeCacheClient();
      const storeAt = (nowMs: number) =>
        new CachedVerificationConfigStore(inner, redis, {
          ttlSeconds: TTL_SECONDS,
          timeoutMs: TIMEOUT_MS,
          now: () => nowMs,
        });
      const read = vi.spyOn(inner, 'read');

      await Promise.all([storeAt(NOW_MS).read(ID), storeAt(NOW_MS + 5).read(ID)]);

      const generation = redis.values.get(GENERATION_KEY);
      expect([String(NOW_MS), String(NOW_MS + 5)]).toContain(generation);
      expect(redis.entryKeys()).toEqual([`verification-configs:${generation}:read:${ID}`]);
      // Both readers now share the entry.
      await storeAt(NOW_MS + 9).read(ID);
      expect(read).toHaveBeenCalledTimes(2);
    });

    it('does not read entries of a low generation after the key is lost', async () => {
      const { inner, redis, store } = setup();
      const stale = JSON.stringify(buildVerificationConfig({ id: ID, name: 'Stale', version: 9 }));
      redis.values.set(`verification-configs:0:read:${ID}`, stale);
      redis.values.set(`verification-configs:1:read:${ID}`, stale);
      const read = vi.spyOn(inner, 'read');

      const result = await store.read(ID);

      expect(result.ok && result.value?.name).toBe('Seeker credential');
      expect(read).toHaveBeenCalledTimes(1);
    });

    it('continues from the seeded value when a write follows a key loss', async () => {
      const { redis, store } = setup();
      await store.read(ID);
      redis.values.delete(GENERATION_KEY);

      await store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS + 1));
      const read = await store.read(ID);
      expect(read.ok && read.value?.name).toBe('Renamed');
    });

    it('reads from the inner store when the stored generation is not a number', async () => {
      const { redis, log, store } = setup();
      redis.values.set(GENERATION_KEY, 'abc');
      const result = await store.read(ID);
      expect(result.ok && result.value?.id).toBe(ID);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(redis.entryKeys()).toEqual([]);
    });
  });

  describe('when Redis fails', () => {
    it('reads from the inner store and logs one warning per call', async () => {
      const { inner, redis, log, store } = setup();
      redis.failGet = new Error('redis down');
      const read = vi.spyOn(inner, 'read');

      const result = await store.read(ID);

      expect(result.ok && result.value?.id).toBe(ID);
      expect(read).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigCache.read',
          status: 'failure',
          error: 'redis down',
        }),
      );
    });

    it('falls back for list and findActive too', async () => {
      const { redis, log, store } = setup();
      redis.failGet = new Error('redis down');

      const listed = await store.list(ACTIVE_FILTER);
      const active = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(listed.ok && listed.value.items).toHaveLength(1);
      expect(active.ok && active.value?.id).toBe(ID);
      expect(log.warn).toHaveBeenCalledTimes(2);
    });

    it('returns the record and logs one warning when only the cache write fails', async () => {
      const { redis, log, store } = setup();
      redis.failSet = new Error('redis read-only');

      const result = await store.read(ID);

      expect(result.ok && result.value?.id).toBe(ID);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it('gives up on a call that does not answer within the timeout', async () => {
      const { redis, log, store } = setup({ timeoutMs: 10 });
      redis.hang = true;

      const read = await store.read(ID);
      const updated = await store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(read.ok && read.value?.id).toBe(ID);
      expect(updated.ok && updated.value.name).toBe('Renamed');
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.error).toHaveBeenCalledTimes(1);
    });
  });

  describe('with a time limit of 0', () => {
    it('never calls Redis', async () => {
      const { inner, redis, store } = setup({ ttlSeconds: 0 });
      const read = vi.spyOn(inner, 'read');

      await store.read(ID);
      await store.read(ID);
      await store.list(ACTIVE_FILTER);
      await store.findActive('vc', 'seeker', 'profile_1.0');
      await store.update(ID, { name: 'Renamed' }, 1, ADMIN);
      await store.retire(ID, 2, ADMIN);

      expect(read).toHaveBeenCalledTimes(2);
      expect(redis.calls).toBe(0);
    });
  });
});

describe('findActiveVerificationConfig', () => {
  afterEach(() => _setVerificationConfigStore(null));

  it('returns the active config of a scope through the shared store', async () => {
    const { store, inner } = setup();
    _setVerificationConfigStore(store);
    const findActive = vi.spyOn(inner, 'findActive');

    const first = await findActiveVerificationConfig('vc', 'seeker', 'profile_1.0');
    const second = await findActiveVerificationConfig('vc', 'seeker', 'profile_1.0');

    expect(first.ok && first.value?.id).toBe(ID);
    expect(second).toEqual(first);
    expect(findActive).toHaveBeenCalledTimes(1);
  });

  it('returns null when the scope has no active config', async () => {
    _setVerificationConfigStore(new VerificationConfigStoreFake());
    expect(await findActiveVerificationConfig('vc', 'seeker', 'profile_1.0')).toEqual({
      ok: true,
      value: null,
    });
  });
});
