/**
 * Unit tests for the browser Mappls provider (#1232): suggestions from the
 * Mappls search plugin, points from `/api/geo/place`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { createMapplsPlaceSearch, parseMapplsPluginResults } from '@/lib/geo/mappls-search';

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

type Callback = (data: unknown) => void;
type Win = { mappls?: { search: unknown } };

/** Installs a stand-in for the plugin's `mappls.search` that answers with `answer`. */
function stubPlugin(answer: (query: string, cb: Callback) => void) {
  const calls: Array<{ query: string; options: unknown }> = [];
  (window as unknown as Win).mappls = {
    search: function (this: unknown, query: string, options: unknown, cb: Callback) {
      calls.push({ query, options });
      answer(query, cb);
    },
  };
  return calls;
}

const RESULTS = [
  {
    type: 'LOCALITY',
    placeName: 'Jayanagar',
    placeAddress: 'Bengaluru, Karnataka',
    eLoc: 'ABC123',
  },
  { placeName: 'Koramangala', eLoc: 'DEF456' },
  { placeName: 'No eLoc' },
];

describe('parseMapplsPluginResults', () => {
  it('labels a result with its name and address, and keeps the eLoc as ref', () => {
    expect(parseMapplsPluginResults(RESULTS)).toEqual([
      { label: 'Jayanagar, Bengaluru, Karnataka', ref: 'ABC123' },
      { label: 'Koramangala', ref: 'DEF456' },
    ]);
  });

  it('gives nothing for a non-array answer', () => {
    expect(parseMapplsPluginResults({ error: 'x' })).toEqual([]);
    expect(parseMapplsPluginResults(undefined)).toEqual([]);
  });
});

describe('createMapplsPlaceSearch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    delete (window as unknown as Win).mappls;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('searches India through the plugin and maps the results', async () => {
    const calls = stubPlugin((_q, cb) => cb(RESULTS));

    const out = await createMapplsPlaceSearch('web-key').suggest(' jayanagar ');

    expect(out[0]).toEqual({ label: 'Jayanagar, Bengaluru, Karnataka', ref: 'ABC123' });
    expect(calls).toEqual([{ query: 'jayanagar', options: { region: 'IND' } }]);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives nothing, and logs, without a web key', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    stubPlugin((_q, cb) => cb(RESULTS));

    expect(await createMapplsPlaceSearch().suggest('jayanagar')).toEqual([]);
    expect(error).toHaveBeenCalled();
  });

  it('ignores the answer when the search was aborted meanwhile', async () => {
    const controller = new AbortController();
    stubPlugin((_q, cb) => {
      controller.abort();
      cb(RESULTS);
    });

    expect(await createMapplsPlaceSearch('k').suggest('jayanagar', controller.signal)).toEqual([]);
  });

  it('gives nothing when the plugin throws or never answers', async () => {
    stubPlugin(() => {
      throw new Error('boom');
    });
    expect(await createMapplsPlaceSearch('k').suggest('x')).toEqual([]);

    vi.useFakeTimers();
    stubPlugin(() => {});
    const pending = createMapplsPlaceSearch('k').suggest('x');
    await vi.advanceTimersByTimeAsync(4_000);
    expect(await pending).toEqual([]);
  });

  /** A fresh copy of the module, so each loader test starts with no plugin loaded. */
  async function freshModule() {
    vi.resetModules();
    return import('@/lib/geo/mappls-search');
  }

  it('loads the plugin once with the web key, then searches', async () => {
    const fresh = await freshModule();
    const pending = fresh.createMapplsPlaceSearch('web-key').suggest('jayanagar');
    const script = document.head.querySelector<HTMLScriptElement>('script[data-dpg-mappls="true"]');
    expect(script).not.toBeNull();
    const url = new URL(script!.src);
    expect(url.origin + url.pathname).toBe('https://sdk.mappls.com/map/sdk/plugins');
    expect(url.searchParams.get('access_token')).toBe('web-key');
    expect(url.searchParams.get('libraries')).toBe('search');

    stubPlugin((_q, cb) => cb(RESULTS));
    script!.onload?.(new Event('load'));

    expect(await pending).toHaveLength(2);
    script!.remove();
  });

  it('gives nothing when the plugin fails to load, and tries again next time', async () => {
    const fresh = await freshModule();
    const first = fresh.createMapplsPlaceSearch('k').suggest('x');
    document.head
      .querySelector<HTMLScriptElement>('script[data-dpg-mappls="true"]')!
      .onerror?.(new Event('error'));
    expect(await first).toEqual([]);
    expect(document.head.querySelector('script[data-dpg-mappls="true"]')).toBeNull();

    const second = fresh.createMapplsPlaceSearch('k').suggest('y');
    const script = document.head.querySelector<HTMLScriptElement>('script[data-dpg-mappls="true"]');
    expect(script).not.toBeNull();
    stubPlugin((_q, cb) => cb([]));
    script!.onload?.(new Event('load'));
    expect(await second).toEqual([]);
    script!.remove();
  });

  it('resolves a picked suggestion to its point', async () => {
    fetchMock.mockResolvedValue(json(200, { lat: 12.9, lng: 77.5 }));

    expect(await createMapplsPlaceSearch('k').resolve?.({ label: 'J', ref: 'ABC123' })).toEqual({
      lat: 12.9,
      lng: 77.5,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/geo/place?ref=ABC123');
  });

  it('gives no point for a suggestion without ref, a not-found, or a network failure', async () => {
    const provider = createMapplsPlaceSearch('k');
    expect(await provider.resolve?.({ label: 'J' })).toBeNull();
    fetchMock.mockResolvedValueOnce(json(404, { error: 'LOCATION_NOT_RESOLVED' }));
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
  });

  it('logs a misconfiguration and keeps the pick without a point', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock.mockResolvedValue(json(503, { error: 'GEO_CONFIG_ERROR', message: 'x' }));

    expect(await createMapplsPlaceSearch('k').resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(error).toHaveBeenCalled();
  });
});
