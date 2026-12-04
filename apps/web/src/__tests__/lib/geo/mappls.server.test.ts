/**
 * Unit tests for the server-side Mappls client (#1232).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { parseMapplsPlaceDetails, placeWithMappls } from '@/lib/geo/mappls.server';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('parseMapplsPlaceDetails', () => {
  it('reads numeric and numeric-string coordinates', () => {
    expect(parseMapplsPlaceDetails({ latitude: 12.9, longitude: '77.5' })).toEqual({
      lat: 12.9,
      lng: 77.5,
    });
  });

  it('treats missing or RESTRICTED coordinates as a configuration error', () => {
    expect(() =>
      parseMapplsPlaceDetails({ latitude: 'RESTRICTED', longitude: 'RESTRICTED' }),
    ).toThrow(ConfigError);
    expect(() => parseMapplsPlaceDetails({ name: 'x' })).toThrow(ConfigError);
  });
});

describe('Mappls calls', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('sends the eLoc and key to place details with a deadline', async () => {
    fetchMock.mockResolvedValue(json(200, { latitude: 1, longitude: 2 }));

    expect(await placeWithMappls('ABC123', 'k', 1000)).toEqual({ lat: 1, lng: 2 });
    const [url, init] = fetchMock.mock.calls[0] as [URL, RequestInit];
    expect(url.pathname.endsWith('/ABC123')).toBe(true);
    expect(url.searchParams.get('access_token')).toBe('k');
    expect(init.signal).toBeInstanceOf(AbortSignal);
  });

  it('reads a refused key as a configuration error, without a retry', async () => {
    fetchMock.mockResolvedValue(json(401, {}));
    await expect(placeWithMappls('ABC123', 'k', 1000)).rejects.toBeInstanceOf(ConfigError);
    fetchMock.mockResolvedValue(json(400, { error: 'Invalid Token' }));
    await expect(placeWithMappls('ABC123', 'k', 1000)).rejects.toBeInstanceOf(ConfigError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 5xx once, then reports it as an upstream error', async () => {
    fetchMock.mockResolvedValue(json(502, {}));
    await expect(placeWithMappls('ABC123', 'k', 1000)).rejects.toBeInstanceOf(UpstreamError);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('recovers when the retry of a network error succeeds', async () => {
    fetchMock
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(json(200, { latitude: 1, longitude: 2 }));
    expect(await placeWithMappls('ABC123', 'k', 1000)).toEqual({ lat: 1, lng: 2 });
  });

  it('reports a timeout as UPSTREAM_TIMEOUT without a retry', async () => {
    fetchMock.mockRejectedValue(new DOMException('timed out', 'TimeoutError'));
    await expect(placeWithMappls('ABC123', 'k', 1000)).rejects.toMatchObject({
      code: 'UPSTREAM_TIMEOUT',
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reads 204 and a plain 400 from place details as not found', async () => {
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 204 }));
    expect(await placeWithMappls('ABC123', 'k', 1000)).toBeNull();
    fetchMock.mockResolvedValueOnce(json(400, { message: 'Invalid eloc' }));
    expect(await placeWithMappls('ABC123', 'k', 1000)).toBeNull();
  });
});
