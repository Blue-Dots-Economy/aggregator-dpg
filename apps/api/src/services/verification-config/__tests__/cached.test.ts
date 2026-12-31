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
  describe('read and list', () => {
    it('read goes to the inner store every time and never to Redis', async () => {
      const { inner, redis, store } = setup();
      const read = vi.spyOn(inner, 'read');

      const first = await store.read(ID);
      const second = await store.read(ID);

      expect(read).toHaveBeenCalledTimes(2);
      expect(second).toEqual(first);
      expect(redis.calls).toBe(0);
    });

    it('list goes to the inner store every time and never to Redis', async () => {
      const { inner, redis, store } = setup();
      const list = vi.spyOn(inner, 'list');

      await store.list(ACTIVE_FILTER);
      const second = await store.list(ACTIVE_FILTER);

      expect(list).toHaveBeenCalledTimes(2);
      expect(second.ok && second.value.items).toHaveLength(1);
      expect(redis.calls).toBe(0);
    });

    it('return the stored version after a write whose cache clear failed', async () => {
      const { redis, store } = setup();
      await store.findActive('vc', 'seeker', 'profile_1.0');
      redis.failIncr = new Error('redis down');
      await store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      const read = await store.read(ID);
      const listed = await store.list(ACTIVE_FILTER);
      const active = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(read.ok && read.value).toMatchObject({ name: 'Renamed', version: 2 });
      expect(listed.ok && listed.value.items[0]).toMatchObject({ name: 'Renamed', version: 2 });
      // The lookup for issuing is the only cached read; it is stale until its time limit.
      expect(active.ok && active.value?.version).toBe(1);
      const saved = await store.update(ID, { name: 'Again' }, 2, ADMIN);
      expect(saved.ok && saved.value.version).toBe(3);
    });

    it('work while Redis does not answer', async () => {
      const { redis, log, store } = setup();
      redis.hang = true;
      expect((await store.read(ID)).ok).toBe(true);
      expect((await store.list(ACTIVE_FILTER)).ok).toBe(true);
      expect(log.warn).not.toHaveBeenCalled();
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

    it('restores dates and does not cache an error result', async () => {
      const { inner, redis, store } = setup();
      await store.findActive('vc', 'seeker', 'profile_1.0');
      const cached = await store.findActive('vc', 'seeker', 'profile_1.0');
      expect(cached).toEqual({ ok: true, value: buildVerificationConfig({ id: ID }) });
      expect(cached.ok && cached.value?.createdAt).toBeInstanceOf(Date);

      const failure = { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'forced' } } as const;
      vi.spyOn(inner, 'findActive').mockResolvedValue(failure);
      expect(await store.findActive('vc', 'provider', 'job_posting_1.0')).toEqual(failure);
      expect(redis.entryKeys()).toHaveLength(1);
    });

    it.each(['{"id":42}', 'not json'])(
      'treats the cached value %s as a miss and logs one warning',
      async (value) => {
        const { inner, redis, log, store } = setup();
        await store.findActive('vc', 'seeker', 'profile_1.0');
        const [key] = redis.entryKeys();
        redis.values.set(key ?? '', value);
        const findActive = vi.spyOn(inner, 'findActive');

        const result = await store.findActive('vc', 'seeker', 'profile_1.0');

        expect(result.ok && result.value?.id).toBe(ID);
        expect(findActive).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalledTimes(1);
        expect(log.warn).toHaveBeenCalledWith(
          expect.objectContaining({
            operation: 'verificationConfigCache.read',
            status: 'failure',
            error: 'cache_value_invalid',
          }),
        );
        // The good value replaces the bad one.
        await store.findActive('vc', 'seeker', 'profile_1.0');
        expect(findActive).toHaveBeenCalledTimes(1);
      },
    );
  });

  describe('after a write', () => {
    /** Fills the active entry and returns a spy on the inner lookup. */
    async function warm(ctx: ReturnType<typeof setup>) {
      await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      return vi.spyOn(ctx.inner, 'findActive');
    }

    it('create clears the active entries', async () => {
      const ctx = setup();
      const findActive = await warm(ctx);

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
      await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      expect(findActive).toHaveBeenCalledTimes(1);
    });

    it('update clears the active entries', async () => {
      const ctx = setup();
      const findActive = await warm(ctx);

      const updated = await ctx.store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(updated.ok && updated.value.version).toBe(2);
      const active = await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      expect(findActive).toHaveBeenCalledTimes(1);
      expect(active.ok && active.value?.name).toBe('Renamed');
    });

    it('retire clears the active entries', async () => {
      const ctx = setup();
      const findActive = await warm(ctx);

      const retired = await ctx.store.retire(ID, 1, ADMIN);

      expect(retired.ok && retired.value.status).toBe('retired');
      const active = await ctx.store.findActive('vc', 'seeker', 'profile_1.0');
      expect(findActive).toHaveBeenCalledTimes(1);
      expect(active).toEqual({ ok: true, value: null });
    });

    it('a failed write does not clear the cache', async () => {
      const ctx = setup();
      await warm(ctx);

      const stale = await ctx.store.update(ID, { name: 'Renamed' }, 7, ADMIN);

      expect(stale.ok === false && stale.error.code).toBe('VERSION_MISMATCH');
      expect(ctx.redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS));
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

  describe('the generation key', () => {
    it('is seeded once from the clock when it is missing', async () => {
      const { redis, store } = setup();
      expect(redis.values.has(GENERATION_KEY)).toBe(false);

      await store.findActive('vc', 'seeker', 'profile_1.0');
      await store.findActive('vc', 'seeker', 'profile_1.0');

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
      const findActive = vi.spyOn(inner, 'findActive');

      await Promise.all([
        storeAt(NOW_MS).findActive('vc', 'seeker', 'profile_1.0'),
        storeAt(NOW_MS + 5).findActive('vc', 'seeker', 'profile_1.0'),
      ]);

      const generation = redis.values.get(GENERATION_KEY);
      expect([String(NOW_MS), String(NOW_MS + 5)]).toContain(generation);
      expect(redis.entryKeys()).toHaveLength(1);
      expect(redis.entryKeys()[0]).toContain(`verification-configs:${generation}:active:`);
      // Both readers now share the entry.
      await storeAt(NOW_MS + 9).findActive('vc', 'seeker', 'profile_1.0');
      expect(findActive).toHaveBeenCalledTimes(2);
    });

    it('does not read entries of a low generation after the key is lost', async () => {
      const { inner, redis, store } = setup();
      await store.findActive('vc', 'seeker', 'profile_1.0');
      const [key] = redis.entryKeys();
      const stale = JSON.stringify(buildVerificationConfig({ id: ID, name: 'Stale', version: 9 }));
      redis.values.clear();
      redis.values.set((key ?? '').replace(String(NOW_MS), '0'), stale);
      redis.values.set((key ?? '').replace(String(NOW_MS), '1'), stale);
      const findActive = vi.spyOn(inner, 'findActive');

      const result = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(result.ok && result.value?.name).toBe('Seeker credential');
      expect(findActive).toHaveBeenCalledTimes(1);
    });

    it('continues from the seeded value when a write follows a key loss', async () => {
      const { redis, store } = setup();
      await store.findActive('vc', 'seeker', 'profile_1.0');
      redis.values.delete(GENERATION_KEY);

      await store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(redis.values.get(GENERATION_KEY)).toBe(String(NOW_MS + 1));
      const active = await store.findActive('vc', 'seeker', 'profile_1.0');
      expect(active.ok && active.value?.name).toBe('Renamed');
    });

    it('reads from the inner store when the stored generation is not a number', async () => {
      const { redis, log, store } = setup();
      redis.values.set(GENERATION_KEY, 'abc');
      const result = await store.findActive('vc', 'seeker', 'profile_1.0');
      expect(result.ok && result.value?.id).toBe(ID);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(redis.entryKeys()).toEqual([]);
    });
  });

  describe('when Redis fails', () => {
    it('looks up in the inner store and logs one warning per call', async () => {
      const { inner, redis, log, store } = setup();
      redis.failGet = new Error('redis down');
      const findActive = vi.spyOn(inner, 'findActive');

      const result = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(result.ok && result.value?.id).toBe(ID);
      expect(findActive).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.warn).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigCache.read',
          status: 'failure',
          error: 'redis down',
        }),
      );
    });

    it('returns the record and logs one warning when only the cache write fails', async () => {
      const { redis, log, store } = setup();
      redis.failSet = new Error('redis read-only');

      const result = await store.findActive('vc', 'seeker', 'profile_1.0');

      expect(result.ok && result.value?.id).toBe(ID);
      expect(log.warn).toHaveBeenCalledTimes(1);
    });

    it('gives up on a call that does not answer within the timeout', async () => {
      const { redis, log, store } = setup({ timeoutMs: 10 });
      redis.hang = true;

      const active = await store.findActive('vc', 'seeker', 'profile_1.0');
      const updated = await store.update(ID, { name: 'Renamed' }, 1, ADMIN);

      expect(active.ok && active.value?.id).toBe(ID);
      expect(updated.ok && updated.value.name).toBe('Renamed');
      expect(log.warn).toHaveBeenCalledTimes(1);
      expect(log.error).toHaveBeenCalledTimes(1);
    });
  });

  describe('with a time limit of 0', () => {
    it('never calls Redis', async () => {
      const { inner, redis, store } = setup({ ttlSeconds: 0 });
      const findActive = vi.spyOn(inner, 'findActive');

      await store.findActive('vc', 'seeker', 'profile_1.0');
      await store.findActive('vc', 'seeker', 'profile_1.0');
      await store.update(ID, { name: 'Renamed' }, 1, ADMIN);
      await store.retire(ID, 2, ADMIN);

      expect(findActive).toHaveBeenCalledTimes(2);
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
