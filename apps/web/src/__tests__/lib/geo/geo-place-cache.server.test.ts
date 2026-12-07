/**
 * Unit tests for the Redis cache of resolved Mappls refs (#1232).
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  cachePlace,
  readCachedPlace,
  type PlaceCacheStore,
} from '@/lib/geo/geo-place-cache.server';

const KEY = 'geo:place-ref:v1:mappls:ABC123';
const TTLS = { placeCacheTtlSec: 600, placeNegativeTtlSec: 60 };

const stored = new Map<string, { value: string; ttl: number }>();
const store: PlaceCacheStore = {
  get: (key) => Promise.resolve(stored.get(key)?.value ?? null),
  set: (key, value, _mode, ttl) => {
    stored.set(key, { value, ttl });
    return Promise.resolve('OK');
  },
};

beforeEach(() => stored.clear());

describe('readCachedPlace', () => {
  it('gives undefined on a miss', async () => {
    expect(await readCachedPlace(store, 'ABC123')).toBeUndefined();
  });

  it('gives the cached point on a hit', async () => {
    stored.set(KEY, { value: '{"lat":12.9,"lng":77.5}', ttl: 600 });
    expect(await readCachedPlace(store, 'ABC123')).toEqual({ point: { lat: 12.9, lng: 77.5 } });
  });

  it('gives a null point for the not-found marker', async () => {
    stored.set(KEY, { value: 'none', ttl: 60 });
    expect(await readCachedPlace(store, 'ABC123')).toEqual({ point: null });
  });

  it('treats an unparseable or malformed entry as a miss', async () => {
    stored.set(KEY, { value: '{not json', ttl: 600 });
    expect(await readCachedPlace(store, 'ABC123')).toBeUndefined();
    stored.set(KEY, { value: '{"lat":"12.9"}', ttl: 600 });
    expect(await readCachedPlace(store, 'ABC123')).toBeUndefined();
  });
});

describe('cachePlace', () => {
  it('stores a point with the long TTL', async () => {
    await cachePlace(store, 'ABC123', { lat: 12.9, lng: 77.5 }, TTLS);
    expect(stored.get(KEY)).toEqual({ value: '{"lat":12.9,"lng":77.5}', ttl: 600 });
  });

  it('stores not-found with the short TTL', async () => {
    await cachePlace(store, 'ABC123', null, TTLS);
    expect(stored.get(KEY)).toEqual({ value: 'none', ttl: 60 });
  });

  it('stores nothing when the matching TTL is 0', async () => {
    await cachePlace(store, 'ABC123', { lat: 1, lng: 2 }, { ...TTLS, placeCacheTtlSec: 0 });
    await cachePlace(store, 'ABC123', null, { ...TTLS, placeNegativeTtlSec: 0 });
    expect(stored.size).toBe(0);
  });
});
