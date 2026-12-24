import { describe, it, expect } from 'vitest';
import { RedisIdempotencyStore } from '../redis.js';
import { IDEMPOTENCY_RESPONSE_TTL_SECONDS, IDEMPOTENCY_RUNNING_TTL_SECONDS } from '../interface.js';

/** Just enough of ioredis for the store: SET with EX and NX, GET and DEL. */
class FakeRedis {
  status = 'ready';
  readonly values = new Map<string, string>();
  readonly ttls = new Map<string, number>();
  failWith: Error | null = null;

  async set(key: string, value: string, _ex: 'EX', ttl: number, nx?: 'NX') {
    if (this.failWith) throw this.failWith;
    if (nx && this.values.has(key)) return null;
    this.values.set(key, value);
    this.ttls.set(key, ttl);
    return 'OK';
  }

  async get(key: string) {
    if (this.failWith) throw this.failWith;
    return this.values.get(key) ?? null;
  }

  async eval(_script: string, _keys: number, key: string, expected: string) {
    if (this.failWith) throw this.failWith;
    if (this.values.get(key) !== expected) return 0;
    this.values.delete(key);
    return 1;
  }
}

const ENTRY = { namespace: 'verify', scope: 'user-1', key: 'k-1', bodyHash: 'b-1' };

function setup() {
  const redis = new FakeRedis();
  return { redis, store: new RedisIdempotencyStore(() => redis as never) };
}

describe('RedisIdempotencyStore', () => {
  it('starts a new key with a short running marker', async () => {
    const { redis, store } = setup();
    expect(await store.begin(ENTRY)).toMatchObject({ success: true, value: { kind: 'started' } });
    const [key] = [...redis.values.keys()];
    expect(key).toMatch(/^idem:verify:user-1:[A-Za-z0-9_-]{43}$/);
    expect(key).not.toContain('k-1');
    expect(redis.ttls.get(key ?? '')).toBe(IDEMPOTENCY_RUNNING_TTL_SECONDS);
  });

  it('answers running while the first request has not finished', async () => {
    const { store } = setup();
    await store.begin(ENTRY);
    expect(await store.begin(ENTRY)).toEqual({ success: true, value: { kind: 'running' } });
  });

  it('replays a finished response for a day', async () => {
    const { redis, store } = setup();
    await store.begin(ENTRY);
    await store.complete(ENTRY, { status: 'verified' });
    expect(await store.begin(ENTRY)).toEqual({
      success: true,
      value: { kind: 'replay', response: { status: 'verified' } },
    });
    expect([...redis.ttls.values()]).toEqual([IDEMPOTENCY_RESPONSE_TTL_SECONDS]);
  });

  it('reports a key reused with another body', async () => {
    const { store } = setup();
    await store.begin(ENTRY);
    await store.complete(ENTRY, {});
    expect(await store.begin({ ...ENTRY, bodyHash: 'b-2' })).toEqual({
      success: true,
      value: { kind: 'reused' },
    });
  });

  it('keeps keys of different callers apart', async () => {
    const { store } = setup();
    await store.begin(ENTRY);
    expect(await store.begin({ ...ENTRY, scope: 'user-2' })).toMatchObject({
      success: true,
      value: { kind: 'started' },
    });
  });

  it('lets a retry run again after a release', async () => {
    const { store } = setup();
    const begun = await store.begin(ENTRY);
    const token = begun.success && begun.value.kind === 'started' ? begun.value.token : '';
    await store.release(ENTRY, token);
    expect(await store.begin(ENTRY)).toMatchObject({ success: true, value: { kind: 'started' } });
  });

  it("does not release a later request's marker", async () => {
    const { redis, store } = setup();
    await store.begin(ENTRY);
    const [key] = [...redis.values.keys()];
    redis.values.delete(key ?? '');
    await store.begin(ENTRY);
    await store.release(ENTRY, 'token-of-the-first-request');
    expect(await store.begin(ENTRY)).toEqual({ success: true, value: { kind: 'running' } });
  });

  it('returns an error when Redis fails', async () => {
    const { redis, store } = setup();
    redis.failWith = new Error('connection refused');
    for (const result of [
      await store.begin(ENTRY),
      await store.complete(ENTRY, {}),
      await store.release(ENTRY, 't'),
    ]) {
      expect(result).toMatchObject({
        success: false,
        error: { code: 'IDEMPOTENCY_STORE_UNAVAILABLE' },
      });
    }
  });

  it('returns an error for a stored entry it cannot read', async () => {
    const { redis, store } = setup();
    await store.begin(ENTRY);
    const [key] = [...redis.values.keys()];
    redis.values.set(key ?? '', JSON.stringify({ unexpected: true }));
    expect(await store.begin(ENTRY)).toMatchObject({ success: false });
  });
});
