/**
 * Mappls place search for the address widgets: suggestions from the search plugin and the
 * picked point from its `getPinDetails`, both in the browser with the web key.
 *
 * @module apps/web/lib/geo/mappls-search
 */
import { z } from 'zod';
import type { GeoProvider, GeoSuggestion, LatLng } from './types';

// getPinDetails must be named here: without it the plugin answers with no coordinates.
const PLUGINS_URL = 'https://sdk.mappls.com/map/sdk/plugins?v=3.0&libraries=search,getPinDetails';

/** Default for how long loading the plugin plus one search or pin lookup may take before it counts as no answer. */
export const DEFAULT_PLUGIN_SEARCH_TIMEOUT_MS = 8000;

/** The search plugin: called with a query, answers through `callback`. */
type MapplsSearch = (
  query: string,
  options: { region?: string },
  callback: (result: unknown) => void,
) => unknown;

/** One plugin result; a part of the wrong type reads as absent. */
const PluginPlaceSchema = z.object({
  placeName: z.string().optional().catch(undefined),
  placeAddress: z.string().optional().catch(undefined),
  eLoc: z.string().optional().catch(undefined),
});

/** The pin lookup: called with an eLoc, answers through `callback`. */
type MapplsPinDetails = (options: { pin: string }, callback: (details: unknown) => void) => unknown;

/** The plugin functions this module uses. */
interface MapplsPlugin {
  search: MapplsSearch;
  getPinDetails?: MapplsPinDetails;
}

/** A `getPinDetails` answer; `data` is `{}` for an unknown eLoc. */
const PinDetailsSchema = z.object({
  data: z
    .object({
      eloc: z.string().optional().catch(undefined),
      latitude: z.coerce.number().optional().catch(undefined),
      longitude: z.coerce.number().optional().catch(undefined),
    })
    .optional()
    .catch(undefined),
});

const loading = new Map<string, Promise<MapplsPlugin>>();

/** The plugin's part of the shared `mappls` global, once loaded. */
function pluginFunctions(): MapplsPlugin | undefined {
  const mappls = (window as unknown as { mappls?: { search?: unknown; getPinDetails?: unknown } })
    .mappls;
  if (typeof mappls?.search !== 'function') return undefined;
  const pin = mappls.getPinDetails;
  return {
    search: mappls.search as MapplsSearch,
    ...(typeof pin === 'function' ? { getPinDetails: pin as MapplsPinDetails } : {}),
  };
}

/**
 * Loads the Mappls search plugin once per page, waiting for `mappls.search` itself.
 * A failed load is forgotten so the next call retries.
 *
 * @param webKey - The Mappls web (browser) key.
 * @returns The plugin's functions.
 * @throws Rejects when the script fails to load (bad key, network).
 */
function loadMapplsSearchPlugin(webKey: string): Promise<MapplsPlugin> {
  const ready = pluginFunctions();
  if (ready) return Promise.resolve(ready);
  const url = `${PLUGINS_URL}&access_token=${encodeURIComponent(webKey)}`;
  const pending = loading.get(url);
  if (pending) return pending;
  const promise = new Promise<MapplsPlugin>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onload = () => {
      const plugin = pluginFunctions();
      if (plugin) resolve(plugin);
      else reject(new Error('Mappls script loaded without the expected API'));
    };
    script.onerror = () => reject(new Error('Mappls script failed to load'));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    loading.delete(url);
    throw err;
  });
  loading.set(url, promise);
  return promise;
}

/**
 * Maps the plugin's results to suggestions with an eLoc `ref` and no point.
 *
 * @param result - What the plugin passed to its callback.
 * @returns The suggestions; anything but an array (e.g. an `{ error }` object) gives `[]`.
 */
export function toMapplsSuggestions(result: unknown): GeoSuggestion[] {
  if (!Array.isArray(result)) return [];
  return result.flatMap((item: unknown) => {
    const parsed = PluginPlaceSchema.safeParse(item);
    if (!parsed.success) return [];
    const name = parsed.data.placeName?.trim();
    const ref = parsed.data.eLoc;
    if (!name || !ref) return [];
    const address = parsed.data.placeAddress?.trim();
    return [{ label: address ? `${name}, ${address}` : name, ref }];
  });
}

/**
 * Pure: a `getPinDetails` answer → point.
 *
 * @param details - What `getPinDetails` passed to its callback.
 * @returns The point, or null for an unknown eLoc or an answer without coordinates.
 */
export function toPinPoint(details: unknown): LatLng | null {
  const parsed = PinDetailsSchema.safeParse(details);
  const data = parsed.success ? parsed.data.data : undefined;
  if (!data?.eloc) return null;
  const { latitude: lat, longitude: lng } = data;
  if (lat === undefined || lng === undefined || !Number.isFinite(lat) || !Number.isFinite(lng)) {
    console.error(
      'Place search is misconfigured: Mappls returned no coordinates; keeping the pick without a point',
    );
    return null;
  }
  return { lat, lng };
}

/**
 * Loads the plugin and runs one call through it; resolves `fallback` on timeout or abort.
 *
 * @throws Rejects when the plugin cannot be loaded.
 */
function callPlugin<T>(
  webKey: string,
  start: (plugin: MapplsPlugin, done: (value: T) => void) => void,
  fallback: T,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<T> {
  if (signal?.aborted) return Promise.resolve(fallback);
  return new Promise<T>((resolve, reject) => {
    const settle = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (value: T) => {
      settle();
      resolve(value);
    };
    const onAbort = () => finish(fallback);
    const timer = window.setTimeout(() => finish(fallback), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    loadMapplsSearchPlugin(webKey)
      .then((plugin) => {
        if (signal?.aborted) return;
        start(plugin, (value) => {
          if (!signal?.aborted) finish(value);
        });
      })
      .catch((err: unknown) => {
        settle();
        reject(err instanceof Error ? err : new Error(String(err)));
      });
  });
}

/**
 * Mappls place search provider. Never throws: `suggest` gives `[]` and
 * `resolve` gives null on any failure; failures are logged.
 *
 * @param webKey - The Mappls web (browser) key; absent means no suggestions.
 * @param searchTimeoutMs - Deadline for loading the plugin plus one search or pin lookup.
 * @returns The provider.
 */
export function createMapplsPlaceSearch(
  webKey?: string,
  searchTimeoutMs: number = DEFAULT_PLUGIN_SEARCH_TIMEOUT_MS,
): GeoProvider {
  return {
    async suggest(query: string, signal?: AbortSignal): Promise<GeoSuggestion[]> {
      const q = query.trim();
      if (!q || signal?.aborted) return [];
      if (!webKey) {
        console.error('Place search is misconfigured: no Mappls web key');
        return [];
      }
      try {
        return await callPlugin<GeoSuggestion[]>(
          webKey,
          ({ search }, done) =>
            search(q, { region: 'IND' }, (result) => done(toMapplsSuggestions(result))),
          [],
          searchTimeoutMs,
          signal,
        );
      } catch (err) {
        console.error('Mappls search plugin unavailable:', err);
        return [];
      }
    },
    async resolve(suggestion: GeoSuggestion): Promise<LatLng | null> {
      if (!suggestion.ref || !webKey) return null;
      const eLoc = suggestion.ref;
      try {
        const details = await callPlugin<unknown>(
          webKey,
          ({ getPinDetails }, done) =>
            getPinDetails ? getPinDetails({ pin: eLoc }, done) : done(null),
          null,
          searchTimeoutMs,
        );
        return toPinPoint(details);
      } catch (err) {
        console.error('Mappls pin lookup failed; keeping the pick without a point:', err);
        return null;
      }
    },
  };
}
