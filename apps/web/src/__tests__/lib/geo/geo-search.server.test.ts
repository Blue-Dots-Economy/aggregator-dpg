/**
 * Route tests for GET /api/geo/place (#1232).
 *
 * Mappls is stubbed at `fetch`; the Redis counters use an in-memory stand-in.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { NextRequest } from 'next/server';
import { _resetGeoSearchSettings } from '@/lib/geo/geo-search-settings';

const counts = new Map<string, number>();
vi.mock('@/lib/session/redis-client', () => ({
  getRedisClient: () => ({
    incr: (key: string) => {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return Promise.resolve(next);
    },
    expire: () => Promise.resolve(1),
  }),
}));

import { GET as place } from '@/app/api/geo/place/route';

const ENV = {
  MAP_PROVIDER: 'mappls',
  MAP_PROVIDER_API_KEY: 'cloud-key',
  MAPPLS_PLAN: 'premium',
  GEO_PLACE_PER_MINUTE: '2',
  GEO_PLACE_DAILY_CAP: '100',
} as const;

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const get = (path: string, ip = '1.2.3.4') =>
  new NextRequest(`http://localhost${path}`, { headers: { 'x-forwarded-for': ip } });

describe('GET /api/geo/place', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    for (const [k, v] of Object.entries(ENV)) vi.stubEnv(k, v);
    _resetGeoSearchSettings();
    counts.clear();
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    _resetGeoSearchSettings();
  });

  it('returns the point of an eLoc', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 12.9, longitude: 77.5 }));

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ lat: 12.9, lng: 77.5 });
  });

  it('answers 404 GEO_SEARCH_NOT_AVAILABLE off Mappls, without calling anything', async () => {
    vi.stubEnv('MAP_PROVIDER', 'google-maps');
    _resetGeoSearchSettings();

    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: 'GEO_SEARCH_NOT_AVAILABLE' });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('fails closed with 503 GEO_CONFIG_ERROR when the plan is not premium', async () => {
    vi.stubEnv('MAPPLS_PLAN', 'free');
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

    await place(get('/api/geo/place?ref=ABC123'));
    await place(get('/api/geo/place?ref=ABC123'));
    const res = await place(get('/api/geo/place?ref=ABC123'));

    expect(res.status).toBe(429);
    expect(await res.json()).toMatchObject({ error: 'RATE_LIMITED' });
    expect((await place(get('/api/geo/place?ref=ABC123', '5.6.7.8'))).status).toBe(404);
  });

  it('answers 503 GEOCODER_UNAVAILABLE once the daily cap is spent', async () => {
    vi.stubEnv('GEO_PLACE_DAILY_CAP', '1');
    _resetGeoSearchSettings();
    fetchMock.mockImplementation(() => Promise.resolve(new Response(null, { status: 204 })));

    await place(get('/api/geo/place?ref=ABC123'));
    const res = await place(get('/api/geo/place?ref=ABC123', '5.6.7.8'));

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
});
