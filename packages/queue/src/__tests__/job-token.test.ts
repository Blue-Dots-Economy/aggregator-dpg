/**
 * Unit tests for the job-token store: sealing, the Redis store against a
 * map-backed Redis stub, and the refresh-token claim reader.
 */

import { randomBytes } from 'node:crypto';
import { describe, it, expect } from 'vitest';
import {
  bulkTokenKey,
  parseJobTokenKey,
  readRefreshTokenClaims,
  sealJobToken,
  openJobToken,
  type JobToken,
} from '../job-token.js';
import { RedisJobTokenStore, type JobTokenRedis } from '../job-token-redis.js';
import { InMemoryJobTokenStore } from '../job-token-testing.js';
import { bulkRedisKeys } from '../index.js';

const key = randomBytes(32);
const token: JobToken = {
  clientId: 'aggregator-portal',
  subject: 'kc-sub-1',
  refreshToken: 'offline-refresh-token',
};

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS512' })}.${b64(payload)}.sig`;
}

class MapRedis implements JobTokenRedis {
  readonly data = new Map<string, { value: string; ttl: number }>();
  failNext = false;
  async set(k: string, value: string, _mode: 'EX', ttl: number, cond?: 'XX'): Promise<unknown> {
    if (this.failNext) {
      this.failNext = false;
      throw new Error('redis down');
    }
    if (cond === 'XX' && !this.data.has(k)) return null;
    this.data.set(k, { value, ttl });
    return 'OK';
  }
  async get(k: string): Promise<string | null> {
    return this.data.get(k)?.value ?? null;
  }
  async del(k: string): Promise<number> {
    return this.data.delete(k) ? 1 : 0;
  }
}

describe('job token keys', () => {
  it('puts the bulk token under the upload namespace, so upload cleanup removes it', () => {
    expect(bulkTokenKey('up-1')).toBe('bu:up-1:token');
    expect(bulkRedisKeys('up-1')).toContain(bulkTokenKey('up-1'));
  });
});

describe('parseJobTokenKey', () => {
  it('accepts 32 bytes in base64', () => {
    const r = parseJobTokenKey(key.toString('base64'));
    expect(r.success && r.value.equals(key)).toBe(true);
  });

  it('refuses another length', () => {
    const r = parseJobTokenKey(randomBytes(16).toString('base64'));
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('JOB_TOKEN_KEY_INVALID');
  });
});

describe('sealJobToken / openJobToken', () => {
  it('refuses a value moved under another job key', () => {
    const r = openJobToken(sealJobToken(token, key, 'bu:a:token'), key, 'bu:b:token');
    expect(r.success).toBe(false);
  });

  it('round-trips and never stores the token in clear', () => {
    const sealed = sealJobToken(token, key, 'bu:a:token');
    expect(sealed).not.toContain('offline-refresh-token');
    expect(sealed.startsWith('v1.')).toBe(true);
    expect(openJobToken(sealed, key, 'bu:a:token')).toEqual({ success: true, value: token });
  });

  it('refuses a value sealed with another key', () => {
    const r = openJobToken(sealJobToken(token, key, 'bu:a:token'), randomBytes(32), 'bu:a:token');
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('JOB_TOKEN_UNREADABLE');
  });

  it('refuses a tampered or malformed value', () => {
    const sealed = sealJobToken(token, key, 'bu:a:token');
    const parts = sealed.split('.');
    const tampered = [...parts.slice(0, 3), Buffer.from('x').toString('base64url')].join('.');
    for (const bad of [tampered, 'v2.a.b.c', 'garbage']) {
      const r = openJobToken(bad, key, 'bu:a:token');
      expect(r.success).toBe(false);
    }
  });
});

describe('RedisJobTokenStore', () => {
  it('stores the sealed token with a TTL and reads it back', async () => {
    const redis = new MapRedis();
    const store = new RedisJobTokenStore(redis, key);
    expect((await store.put('bu:u:token', token, 600)).success).toBe(true);
    const raw = redis.data.get('bu:u:token');
    expect(raw?.ttl).toBe(600);
    expect(raw?.value).not.toContain(token.refreshToken);
    expect(await store.get('bu:u:token')).toEqual({ success: true, value: token });
  });

  it('answers null for a missing key and removes a key', async () => {
    const store = new RedisJobTokenStore(new MapRedis(), key);
    expect(await store.get('none')).toEqual({ success: true, value: null });
    await store.put('k', token, 60);
    expect((await store.delete('k')).success).toBe(true);
    expect(await store.get('k')).toEqual({ success: true, value: null });
  });

  it('replaces a token only while its key still exists', async () => {
    const redis = new MapRedis();
    const store = new RedisJobTokenStore(redis, key);
    const rotated = { ...token, refreshToken: 'offline-2' };
    expect(await store.replace('bu:u:token', rotated, 600)).toEqual({
      success: true,
      value: false,
    });
    expect(redis.data.has('bu:u:token')).toBe(false);
    await store.put('bu:u:token', token, 60);
    expect(await store.replace('bu:u:token', rotated, 600)).toEqual({ success: true, value: true });
    expect(await store.get('bu:u:token')).toEqual({ success: true, value: rotated });
    expect(redis.data.get('bu:u:token')?.ttl).toBe(600);
  });

  it('answers JOB_TOKEN_STORE_UNAVAILABLE when a replace fails', async () => {
    const redis = new MapRedis();
    redis.failNext = true;
    const r = await new RedisJobTokenStore(redis, key).replace('k', token, 60);
    expect(r.success).toBe(false);
  });

  it('answers JOB_TOKEN_STORE_UNAVAILABLE when Redis fails', async () => {
    const redis = new MapRedis();
    redis.failNext = true;
    const r = await new RedisJobTokenStore(redis, key).put('k', token, 60);
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('JOB_TOKEN_STORE_UNAVAILABLE');
  });

  it('answers JOB_TOKEN_UNREADABLE for a value it cannot open', async () => {
    const redis = new MapRedis();
    redis.data.set('k', { value: 'garbage', ttl: 60 });
    const r = await new RedisJobTokenStore(redis, key).get('k');
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('JOB_TOKEN_UNREADABLE');
  });
});

describe('InMemoryJobTokenStore', () => {
  it('behaves like the Redis store', async () => {
    const store = new InMemoryJobTokenStore();
    expect(await store.replace('k', token, 60)).toEqual({ success: true, value: false });
    await store.put('k', token, 60);
    expect(await store.get('k')).toEqual({ success: true, value: token });
    expect(await store.replace('k', token, 90)).toEqual({ success: true, value: true });
    expect(store.ttls.get('k')).toBe(90);
    await store.delete('k');
    expect(await store.get('k')).toEqual({ success: true, value: null });
  });
});

describe('readRefreshTokenClaims', () => {
  it('reads sub, azp and typ from the payload', () => {
    expect(
      readRefreshTokenClaims(jwt({ sub: 's', azp: 'aggregator-portal', typ: 'Offline' })),
    ).toEqual({
      sub: 's',
      azp: 'aggregator-portal',
      typ: 'Offline',
    });
  });

  it('answers null for anything that is not a JWT with those claims', () => {
    expect(readRefreshTokenClaims('opaque')).toBeNull();
    expect(readRefreshTokenClaims('a.%%%.c')).toBeNull();
    expect(readRefreshTokenClaims(jwt({ sub: 's' }))).toBeNull();
  });
});
