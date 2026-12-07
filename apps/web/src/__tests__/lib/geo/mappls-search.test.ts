/**
 * Unit tests for the browser Mappls provider (#1232): suggestions from the
 * Mappls search plugin, points from `/api/geo/place`.
 *
 * Added scripts are captured instead of letting jsdom fetch them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toMapplsSuggestions } from '@/lib/geo/mappls-search';

type Callback = (result: unknown) => void;
type Win = { mappls?: Record<string, unknown> };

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

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

let added: HTMLScriptElement[] = [];

/** A plugin `search` stand-in that answers each query through `answer`. */
function searchStub(answer: (query: string, cb: Callback) => void) {
  const calls: Array<{ query: string; options: unknown }> = [];
  const search = (query: string, options: unknown, cb: Callback) => {
    calls.push({ query, options });
    answer(query, cb);
  };
  return { search, calls };
}

/** Simulates the last added script finishing, setting `globals` on `window.mappls`. */
function finishLastScript(globals: Record<string, unknown>) {
  const w = window as unknown as Win;
  w.mappls = { ...(w.mappls ?? {}), ...globals };
  added[added.length - 1]?.onload?.(new Event('load'));
}

/** A fresh copy of the module, so each test starts with no plugin loaded. */
async function freshModule() {
  vi.resetModules();
  return import('@/lib/geo/mappls-search');
}

describe('toMapplsSuggestions', () => {
  it('labels a result with its name and address, and keeps the eLoc as ref', () => {
    expect(toMapplsSuggestions(RESULTS)).toEqual([
      { label: 'Jayanagar, Bengaluru, Karnataka', ref: 'ABC123' },
      { label: 'Koramangala', ref: 'DEF456' },
    ]);
  });

  it('gives nothing for a non-array answer, such as the empty-query error object', () => {
    expect(toMapplsSuggestions({ error: 'Provide HTML input or search string' })).toEqual([]);
    expect(toMapplsSuggestions(undefined)).toEqual([]);
  });
});

describe('createMapplsPlaceSearch', () => {
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    added = [];
    vi.spyOn(document.head, 'appendChild').mockImplementation(<T extends Node>(node: T) => {
      added.push(node as unknown as HTMLScriptElement);
      return node;
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});
    fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
  });

  afterEach(() => {
    delete (window as unknown as Win).mappls;
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  it('loads the plugin once with the web key, then searches India', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    const provider = createMapplsPlaceSearch('web-key');
    const stub = searchStub((_q, cb) => cb(RESULTS));

    const first = provider.suggest(' jayanagar ');
    const second = provider.suggest('koramangala');
    expect(added).toHaveLength(1);
    const url = new URL(added[0]!.src);
    expect(url.origin + url.pathname).toBe('https://sdk.mappls.com/map/sdk/plugins');
    expect(url.searchParams.get('access_token')).toBe('web-key');
    expect(url.searchParams.get('libraries')).toBe('search');
    finishLastScript({ search: stub.search });

    expect((await first)[0]).toEqual({ label: 'Jayanagar, Bengaluru, Karnataka', ref: 'ABC123' });
    await second;
    expect(stub.calls[0]).toEqual({ query: 'jayanagar', options: { region: 'IND' } });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('waits for mappls.search itself, not just the mappls global', async () => {
    (window as unknown as Win).mappls = { Map: function MapCtor() {} };
    const { createMapplsPlaceSearch } = await freshModule();

    const pending = createMapplsPlaceSearch('k').suggest('x');
    expect(added).toHaveLength(1);
    finishLastScript({ search: searchStub((_q, cb) => cb([])).search });

    expect(await pending).toEqual([]);
  });

  it('gives nothing when the plugin fails to load, and retries on the next call', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    const provider = createMapplsPlaceSearch('bad-key');

    const first = provider.suggest('x');
    added[0]?.onerror?.(new Event('error'));
    expect(await first).toEqual([]);

    const second = provider.suggest('y');
    expect(added).toHaveLength(2);
    finishLastScript({ search: searchStub((_q, cb) => cb(RESULTS)).search });
    expect(await second).toHaveLength(2);
  });

  it('gives nothing, and logs, without a web key', async () => {
    const { createMapplsPlaceSearch } = await freshModule();

    expect(await createMapplsPlaceSearch().suggest('jayanagar')).toEqual([]);
    expect(added).toHaveLength(0);
    expect(console.error).toHaveBeenCalled();
  });

  it('gives nothing once aborted, even if the plugin answers later', async () => {
    let answer: Callback = () => {};
    (window as unknown as Win).mappls = {
      search: searchStub((_q, cb) => (answer = cb)).search,
    };
    const { createMapplsPlaceSearch } = await freshModule();
    const controller = new AbortController();

    const pending = createMapplsPlaceSearch('k').suggest('jayanagar', controller.signal);
    await Promise.resolve();
    controller.abort();
    answer(RESULTS);

    expect(await pending).toEqual([]);
  });

  it('gives nothing when the plugin throws or never answers', async () => {
    (window as unknown as Win).mappls = {
      search: searchStub(() => {
        throw new Error('boom');
      }).search,
    };
    const { createMapplsPlaceSearch } = await freshModule();
    expect(await createMapplsPlaceSearch('k').suggest('x')).toEqual([]);

    vi.useFakeTimers();
    (window as unknown as Win).mappls = { search: searchStub(() => {}).search };
    const pending = createMapplsPlaceSearch('k').suggest('x');
    await vi.advanceTimersByTimeAsync(8000);
    expect(await pending).toEqual([]);
  });

  it('gives up on the search after the configured deadline', async () => {
    vi.useFakeTimers();
    (window as unknown as Win).mappls = { search: searchStub(() => {}).search };
    const { createMapplsPlaceSearch } = await freshModule();
    let settled = false;
    const pending = createMapplsPlaceSearch('k', 2000)
      .suggest('x')
      .then((r) => {
        settled = true;
        return r;
      });

    await vi.advanceTimersByTimeAsync(1999);
    expect(settled).toBe(false);
    await vi.advanceTimersByTimeAsync(1);
    expect(await pending).toEqual([]);
  });

  it('resolves a picked suggestion to its point', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    fetchMock.mockResolvedValue(json(200, { lat: 12.9, lng: 77.5 }));

    expect(await createMapplsPlaceSearch('k').resolve?.({ label: 'J', ref: 'ABC123' })).toEqual({
      lat: 12.9,
      lng: 77.5,
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/geo/place?ref=ABC123');
  });

  it('gives no point for a suggestion without ref, a not-found, or a network failure', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    const provider = createMapplsPlaceSearch('k');
    expect(await provider.resolve?.({ label: 'J' })).toBeNull();
    fetchMock.mockResolvedValueOnce(json(404, { error: 'LOCATION_NOT_RESOLVED' }));
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      'Mappls place lookup failed; keeping the pick without a point:',
      expect.any(TypeError),
    );
  });

  it('gives no point for a 401 or 403, warning once and without an error', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const provider = createMapplsPlaceSearch('k');
    fetchMock.mockResolvedValueOnce(json(401, { code: 'NO_ACTIVE_SESSION' }));
    fetchMock.mockResolvedValueOnce(json(403, { error: 'CROSS_SITE_REJECTED' }));
    fetchMock.mockResolvedValueOnce(json(401, { code: 'NO_ACTIVE_SESSION' }));

    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(console.error).not.toHaveBeenCalled();
  });

  it('logs a misconfiguration and keeps the pick without a point', async () => {
    const { createMapplsPlaceSearch } = await freshModule();
    fetchMock.mockResolvedValue(json(503, { error: 'GEO_CONFIG_ERROR', message: 'x' }));

    expect(await createMapplsPlaceSearch('k').resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      'Place search is misconfigured; keeping the pick without a point',
    );
  });
});
