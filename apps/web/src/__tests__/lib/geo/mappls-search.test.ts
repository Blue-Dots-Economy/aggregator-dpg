/**
 * Unit tests for the browser Mappls provider (#1232): suggestions and picked
 * points from the Mappls search plugin (`search`, `getPinDetails`).
 *
 * Added scripts are captured instead of letting jsdom fetch them.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { toMapplsSuggestions, toPinPoint } from '@/lib/geo/mappls-search';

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
    expect(url.searchParams.get('libraries')).toBe('search,getPinDetails');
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

  /** Loads the module with a plugin whose `getPinDetails` answers through `answer`. */
  async function withPins(answer: (pin: string, cb: Callback) => void) {
    const { createMapplsPlaceSearch } = await freshModule();
    const pins: string[] = [];
    (window as unknown as Win).mappls = {
      search: searchStub(() => {}).search,
      getPinDetails: (options: { pin: string }, cb: Callback) => {
        pins.push(options.pin);
        answer(options.pin, cb);
      },
    };
    return { provider: createMapplsPlaceSearch('k', 1000), pins };
  }

  it('resolves a picked suggestion to its point with getPinDetails, without a server call', async () => {
    const { provider, pins } = await withPins((pin, cb) =>
      cb({ data: { eloc: pin, latitude: 12.9, longitude: '77.5' } }),
    );

    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toEqual({
      lat: 12.9,
      lng: 77.5,
    });
    expect(pins).toEqual(['ABC123']);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives no point for a suggestion without ref, no web key, or an unknown eLoc', async () => {
    const { provider } = await withPins((_pin, cb) => cb({ data: {} }));
    expect(await provider.resolve?.({ label: 'J' })).toBeNull();
    expect(await provider.resolve?.({ label: 'J', ref: 'ZZZZZ9' })).toBeNull();
    const { createMapplsPlaceSearch } = await freshModule();
    expect(
      await createMapplsPlaceSearch(undefined).resolve?.({ label: 'J', ref: 'ABC123' }),
    ).toBeNull();
    expect(console.error).not.toHaveBeenCalled();
  });

  it('gives no point when getPinDetails is missing, never answers, or the plugin fails to load', async () => {
    vi.useFakeTimers();
    const { provider } = await withPins(() => {});
    const pending = provider.resolve?.({ label: 'J', ref: 'ABC123' });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toBeNull();

    (window as unknown as Win).mappls = { search: searchStub(() => {}).search };
    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();

    const { createMapplsPlaceSearch } = await freshModule();
    delete (window as unknown as Win).mappls;
    const failing = createMapplsPlaceSearch('k').resolve?.({ label: 'J', ref: 'ABC123' });
    added[added.length - 1]?.onerror?.(new Event('error'));
    expect(await failing).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      'Mappls pin lookup failed; keeping the pick without a point:',
      expect.any(Error),
    );
  });

  it('logs a misconfiguration when Mappls returns the eLoc without coordinates', async () => {
    const { provider } = await withPins((pin, cb) =>
      cb({ data: { eloc: pin, latitude: 'RESTRICTED' } }),
    );

    expect(await provider.resolve?.({ label: 'J', ref: 'ABC123' })).toBeNull();
    expect(console.error).toHaveBeenCalledWith(
      'Place search is misconfigured: Mappls returned no coordinates; keeping the pick without a point',
    );
  });
});

describe('toPinPoint', () => {
  it('reads the point of a known eLoc and ignores anything else', () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(toPinPoint({ data: { eloc: 'A', latitude: 1, longitude: 2 } })).toEqual({
      lat: 1,
      lng: 2,
    });
    expect(toPinPoint({ data: {} })).toBeNull();
    expect(toPinPoint(null)).toBeNull();
    expect(toPinPoint('nonsense')).toBeNull();
    vi.restoreAllMocks();
  });
});
