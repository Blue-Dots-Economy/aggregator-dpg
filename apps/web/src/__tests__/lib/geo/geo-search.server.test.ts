/**
 * Route tests for GET /api/geo/place (#1232).
 *
 * Mappls is stubbed at `fetch`; the Redis counters use an in-memory stand-in
 * and the session store its fake.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetGeoSearchSettings } from '@/lib/geo/geo-search-settings';
import { logger } from '@/lib/logger';
import { SESSION_COOKIE } from '@/lib/cookies';
import { SessionStoreFake, buildSessionData } from '@/lib/session/testing';

const counts = new Map<string, number>();
const stored = new Map<string, { value: string; ttl: number }>();
const memoryRedis = {
  incr: (key: string) => {
    const next = (counts.get(key) ?? 0) + 1;
    counts.set(key, next);
    return Promise.resolve(next);
  },
  expire: () => Promise.resolve(1),
  get: (key: string) => Promise.resolve(stored.get(key)?.value ?? null),
  set: (key: string, value: string, _mode: 'EX', ttl: number) => {
    stored.set(key, { value, ttl });
    return Promise.resolve('OK');
  },
};
const redis = { client: (): unknown => memoryRedis };
vi.mock('@/lib/session/redis-client', () => ({ getRedisClient: () => redis.client() }));
const sessions = new SessionStoreFake({ ttlSec: 60 });
vi.mock('@/lib/session', () => ({ getSessionStore: () => sessions }));

import { GET as place } from '@/app/api/geo/place/route';
import { _resetGeoPlaceConfigLog } from '@/lib/geo/geo-search.server';

const KEY = 'geo:place-ref:v1:mappls:ABC123';
const hang = () => new Promise<never>(() => {});

const ENV = {
  MAP_PROVIDER: 'mappls',
  MAP_PROVIDER_API_KEY: 'cloud-key',
  GEO_PLACE_PER_MINUTE: '2',
  GEO_PLACE_DAILY_CAP: '100',
} as const;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const SID = 'sess-geo';

const get = (path: string, ip = '1.2.3.4', headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost${path}`, {
    headers: { 'x-forwarded-for': ip, cookie: `${SESSION_COOKIE}=${SID}`, ...headers },
  });

const anonymous = (path: string) =>
  new NextRequest(`http://localhost${path}`, { headers: { 'x-forwarded-for': '1.2.3.4' } });

describe('GET /api/geo/place', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    _resetGeoSearchSettings();
    _resetGeoPlaceConfigLog();
    counts.clear();
    stored.clear();
    redis.client = () => memoryRedis;
    sessions.seed([{ sid: SID, data: buildSessionData() }]);
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    _resetGeoSearchSettings();
  });

  it('returns the point of an eLoc', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lat: 12.9, lng: 77.5 });
  });

  it('answers 404 GEO_PLACE_NOT_AVAILABLE off Mappls, without calling anything', async () => {
    vi.stubEnv('MAP_PROVIDER', 'google-maps');
    _resetGeoSearchSettings();

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'GEO_PLACE_NOT_AVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed with 503 GEO_CONFIG_ERROR when the cloud key is unset', async () => {
    vi.stubEnv('MAP_PROVIDER_API_KEY', '');
    _resetGeoSearchSettings();

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEO_CONFIG_ERROR' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects a missing or malformed ref with 400', async () => {
    expect((await place(get('/api/geo/place'))).status).toBe(400);
    expect((await place(get('/api/geo/place?ref=ab'))).status).toBe(400);
    expect((await place(get('/api/geo/place?ref=ABCDEFGHIJK'))).status).toBe(400);
    expect((await place(get('/api/geo/place?ref=ABC123/../x'))).status).toBe(400);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('answers 429 RATE_LIMITED past the per-IP limit', async () => {
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));

    await place(get('/api/geo/place?ref=ABC001'));
    await place(get('/api/geo/place?ref=ABC002'));
    const res = await place(get('/api/geo/place?ref=ABC003'));

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'RATE_LIMITED' });
    expect((await place(get('/api/geo/place?ref=ABC004', '5.6.7.8'))).status).toBe(404);
  });

  it('answers 503 GEOCODER_UNAVAILABLE once the daily cap is spent', async () => {
    vi.stubEnv('GEO_PLACE_DAILY_CAP', '1');
    _resetGeoSearchSettings();
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));

    await place(get('/api/geo/place?ref=ABC001'));
    const res = await place(get('/api/geo/place?ref=ABC002', '5.6.7.8'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
  });

  it('maps a refused key to 503 GEO_CONFIG_ERROR', async () => {
    fetchMock.mockResolvedValue(json(401, {}));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEO_CONFIG_ERROR' });
  });

  it('maps a key without the coordinates add-on to 503 GEO_CONFIG_ERROR', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 'RESTRICTED', longitude: 'RESTRICTED' }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(await res.json()).toMatchObject({ error: 'GEO_CONFIG_ERROR' });
  });

  it('maps a timeout to 503 GEOCODER_UNAVAILABLE', async () => {
    fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
  });

  it('answers 404 LOCATION_NOT_RESOLVED for an unknown eLoc', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'LOCATION_NOT_RESOLVED' });
  });

  it('logs a missing cloud key once, and answers 503 GEO_CONFIG_ERROR every time', async () => {
    vi.stubEnv('MAP_PROVIDER_API_KEY', '');
    _resetGeoSearchSettings();
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    const first = await place(get('/api/geo/place?ref=ABC123'));
    const second = await place(get('/api/geo/place?ref=ABC123'));

    expect(first.status).toBe(503);
    expect(await second.json()).toMatchObject({ error: 'GEO_CONFIG_ERROR' });
    expect(error).toHaveBeenCalledTimes(1);
  });

  it('fails closed with 503 when the Redis client cannot be had, without calling Mappls', async () => {
    redis.client = () => {
      throw new Error('Redis client is shutting down');
    };
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'geo.admitGeoCall', status: 'failure' }),
    );
  });

  it('fails closed with 503 when admission errors, without calling Mappls', async () => {
    redis.client = () => ({ ...memoryRedis, incr: () => Promise.reject(new Error('down')) });
    vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed with 503 past the Redis deadline when Redis hangs, and warns', async () => {
    redis.client = () => ({ incr: hang, expire: hang, get: hang, set: hang });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'geo.place.cacheRead', status: 'skipped' }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'geo.admitGeoCall', status: 'failure' }),
    );
  });

  it('serves a same-site caller without a session (the public registration forms)', async () => {
    fetchMock.mockResolvedValueOnce(json(200, { latitude: 12.9, longitude: 77.6 }));

    const res = await place(anonymous('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lat: 12.9, lng: 77.6 });
  });

  it('maps a spent Mappls quota (403) to 503 GEOCODER_UNAVAILABLE and does not cache it', async () => {
    fetchMock.mockResolvedValue(json(403, {}));

    const res = await place(get('/api/geo/place?ref=ABC123'));
    const again = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
    expect(again.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('answers 403 CROSS_SITE_REJECTED for a cross-site Origin or fetch site', async () => {
    const byOrigin = await place(
      get('/api/geo/place?ref=ABC123', '1.2.3.4', { origin: 'https://evil.example' }),
    );
    const bySite = await place(
      get('/api/geo/place?ref=ABC123', '1.2.3.4', { 'sec-fetch-site': 'cross-site' }),
    );

    expect(byOrigin.status).toBe(403);
    expect(await byOrigin.json()).toMatchObject({ error: 'CROSS_SITE_REJECTED' });
    expect(bySite.status).toBe(403);
    expect(counts.size).toBe(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('admits a signed-in same-origin browser request', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    const res = await place(
      get('/api/geo/place?ref=ABC123', '1.2.3.4', {
        origin: 'http://localhost',
        'sec-fetch-site': 'same-origin',
      }),
    );

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lat: 12.9, lng: 77.5 });
  });

  it('answers a cached point without calling Mappls or counting against the limits', async () => {
    stored.set(KEY, { value: JSON.stringify({ lat: 1, lng: 2 }), ttl: 60 });

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(await res.json()).toEqual({ lat: 1, lng: 2 });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(counts.size).toBe(0);
  });

  it('caches a resolved point with the long TTL', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    await place(get('/api/geo/place?ref=ABC123'));
    const again = await place(get('/api/geo/place?ref=ABC123'));

    expect(stored.get(KEY)).toEqual({ value: '{"lat":12.9,"lng":77.5}', ttl: 2_592_000 });
    expect(await again.json()).toEqual({ lat: 12.9, lng: 77.5 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('caches an unknown eLoc briefly and answers the same 404 from the cache', async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));

    await place(get('/api/geo/place?ref=ABC123'));
    const again = await place(get('/api/geo/place?ref=ABC123'));

    expect(stored.get(KEY)).toEqual({ value: 'none', ttl: 3_600 });
    expect(again.status).toBe(404);
    expect(await again.json()).toMatchObject({ error: 'LOCATION_NOT_RESOLVED' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('never caches a timeout or a config error', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    await place(get('/api/geo/place?ref=ABC123'));
    fetchMock.mockResolvedValueOnce(json(401, {}));
    await place(get('/api/geo/place?ref=ABC123'));

    expect(stored.size).toBe(0);
  });

  it('answers 503 GEOCODER_UNAVAILABLE for a Mappls 400, and does not cache it', async () => {
    fetchMock.mockResolvedValue(json(400, { message: 'Invalid eloc' }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(503);
    expect(await res.json()).toMatchObject({ error: 'GEOCODER_UNAVAILABLE' });
    expect(stored.size).toBe(0);
  });

  it('skips caching when both TTLs are 0', async () => {
    vi.stubEnv('GEO_PLACE_CACHE_TTL_SECONDS', '0');
    vi.stubEnv('GEO_PLACE_NEGATIVE_TTL_SECONDS', '0');
    _resetGeoSearchSettings();
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    await place(get('/api/geo/place?ref=ABC123'));

    expect(stored.size).toBe(0);
  });

  it('tolerates Redis errors on the cache read and write', async () => {
    redis.client = () => ({
      ...memoryRedis,
      get: () => Promise.reject(new Error('read failed')),
      set: () => Promise.reject(new Error('write failed')),
    });
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(200);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'geo.place.cacheRead' }),
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'geo.place.cacheWrite' }),
    );
  });
});
