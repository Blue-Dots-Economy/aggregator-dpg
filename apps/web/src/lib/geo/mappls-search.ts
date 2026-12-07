/**
 * Mappls place search for the address widgets. Suggestions come from the
 * official Mappls browser search plugin (web key); a picked suggestion's point
 * comes from this app's `/api/geo/place` route, since Mappls gives coordinates
 * only to the server-only cloud key. Suggestions carry an eLoc `ref` but no point.
 *
 * Matches Signals-DPG `apps/ui/src/lib/geo/mappls-search.ts` and the plugin
 * loader in `apps/ui/src/lib/mappls-sdk.ts`.
 *
 * @module apps/web/lib/geo/mappls-search
 */
import { z } from 'zod';
import type { GeoProvider, GeoSuggestion, LatLng } from './types';

const PLUGINS_URL = 'https://sdk.mappls.com/map/sdk/plugins?v=3.0&libraries=search';

/** Default for how long loading the plugin plus one search may take before it counts as no suggestions. */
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

/** A `/api/geo/place` body: a point, or a refusal code. */
const PlaceBodySchema = z.object({
  lat: z.number().optional().catch(undefined),
  lng: z.number().optional().catch(undefined),
  error: z.string().optional().catch(undefined),
});

const loading = new Map<string, Promise<MapplsSearch>>();

let warnedRefused = false;

/** Warns once per page load that place lookup refused this caller (signed out or cross-site). */
function warnRefusedOnce(): void {
  if (warnedRefused) return;
  warnedRefused = true;
  console.warn('Place lookup needs a signed-in session; keeping picks without a point');
}

/** The plugin's part of the shared `mappls` global, once loaded. */
function searchFunction(): MapplsSearch | undefined {
  const search: unknown = (window as unknown as { mappls?: { search?: unknown } }).mappls?.search;
  return typeof search === 'function' ? (search as MapplsSearch) : undefined;
}

/**
 * Loads the Mappls search plugin once per page. Waits for `mappls.search`
 * itself, not just the `mappls` global; a failed load is forgotten so the
 * next call retries.
 *
 * @param webKey - The Mappls web (browser) key.
 * @returns The plugin's search function.
 * @throws Rejects when the script fails to load (bad key, network).
 */
function loadMapplsSearchPlugin(webKey: string): Promise<MapplsSearch> {
  const ready = searchFunction();
  if (ready) return Promise.resolve(ready);
  const url = `${PLUGINS_URL}&access_token=${encodeURIComponent(webKey)}`;
  const pending = loading.get(url);
  if (pending) return pending;
  const promise = new Promise<MapplsSearch>((resolve, reject) => {
    const script = document.createElement('script');
    script.src = url;
    script.async = true;
    script.onload = () => {
      const search = searchFunction();
      if (search) resolve(search);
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
 * Runs one plugin search; resolves `[]` on timeout or abort.
 *
 * @throws Rejects when the plugin cannot be loaded or throws.
 */
function pluginSearch(
  webKey: string,
  query: string,
  timeoutMs: number,
  signal?: AbortSignal,
): Promise<GeoSuggestion[]> {
  return new Promise<GeoSuggestion[]>((resolve, reject) => {
    const settle = () => {
      window.clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
    };
    const finish = (value: GeoSuggestion[]) => {
      settle();
      resolve(value);
    };
    const onAbort = () => finish([]);
    const timer = window.setTimeout(() => finish([]), timeoutMs);
    signal?.addEventListener('abort', onAbort, { once: true });
    loadMapplsSearchPlugin(webKey)
      .then((search) => {
        if (signal?.aborted) return;
        search(query, { region: 'IND' }, (result) => {
          if (!signal?.aborted) finish(toMapplsSuggestions(result));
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
 * @param searchTimeoutMs - Deadline for loading the plugin plus one search.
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
        return await pluginSearch(webKey, q, searchTimeoutMs, signal);
      } catch (err) {
        console.error('Mappls search plugin unavailable:', err);
        return [];
      }
    },
    async resolve(suggestion: GeoSuggestion): Promise<LatLng | null> {
      if (!suggestion.ref) return null;
      try {
        const res = await fetch(`/api/geo/place?ref=${encodeURIComponent(suggestion.ref)}`);
        if (res.status === 401 || res.status === 403) {
          warnRefusedOnce();
          return null;
        }
        const parsed = PlaceBodySchema.safeParse(await res.json());
        if (!parsed.success) return null;
        const { lat, lng, error } = parsed.data;
        if (res.status === 503 && error === 'GEO_CONFIG_ERROR') {
          console.error('Place search is misconfigured; keeping the pick without a point');
          return null;
        }
        return res.ok && lat !== undefined && lng !== undefined ? { lat, lng } : null;
      } catch (err) {
        console.error('Mappls place lookup failed; keeping the pick without a point:', err);
        return null;
      }
    },
  };
}
