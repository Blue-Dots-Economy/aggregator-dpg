/**
 * Mappls place search for the address widgets. Suggestions come from the
 * official Mappls browser search plugin (web key); a picked suggestion's point
 * comes from this app's `/api/geo/place` route, since the coordinates lookup
 * needs the server-only cloud key. Suggestions carry an eLoc `ref` but no point.
 *
 * Matches Signals-DPG `apps/ui/src/lib/geo/mappls-search.ts`.
 *
 * @module apps/web/lib/geo/mappls-search
 */
import { z } from 'zod';
import type { GeoProvider, GeoSuggestion, LatLng } from './types';

/** Deadline for the plugin to load or answer one search. */
const SEARCH_TIMEOUT_MS = 4_000;

/** The part of the Mappls plugin namespace this module calls. */
type MapplsNS = {
  search: new (
    query: string,
    options: { region: string },
    callback: (data: unknown) => void,
  ) => unknown;
};

let scriptPromise: Promise<void> | null = null;

/** One plugin result; a part of the wrong type reads as absent. */
const PluginResultSchema = z.object({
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

/** The loaded plugin namespace, if any. */
function mapplsNs(): MapplsNS | undefined {
  const ns = (window as unknown as { mappls?: Partial<MapplsNS> }).mappls;
  return typeof ns?.search === 'function' ? (ns as MapplsNS) : undefined;
}

/**
 * Loads the Mappls search plugin once per page through a shared `<script>` tag.
 *
 * @param webKey - The Mappls web (browser) key.
 * @returns Resolves once `mappls.search` exists; a failed load can be retried.
 */
function loadSearchPlugin(webKey: string): Promise<void> {
  if (mapplsNs()) return Promise.resolve();
  if (scriptPromise) return scriptPromise;
  scriptPromise = new Promise<void>((resolve, reject) => {
    const script = document.createElement('script');
    const url = new URL('https://sdk.mappls.com/map/sdk/plugins');
    url.searchParams.set('access_token', webKey);
    url.searchParams.set('v', '3.0');
    url.searchParams.set('libraries', 'search');
    script.src = url.toString();
    script.async = true;
    script.dataset.dpgMappls = 'true';
    script.onload = () => (mapplsNs() ? resolve() : reject(new Error('mappls plugin missing')));
    script.onerror = () => reject(new Error('mappls plugin load failed'));
    document.head.appendChild(script);
  }).catch((err: unknown) => {
    scriptPromise = null;
    document.querySelector('script[data-dpg-mappls="true"]')?.remove();
    throw err;
  });
  return scriptPromise;
}

/**
 * Settles with `promise`, or rejects once the search deadline passes.
 *
 * @param promise - The work to bound.
 * @returns The bounded promise.
 */
function withTimeout<T>(promise: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('mappls timeout')), SEARCH_TIMEOUT_MS);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Maps the plugin's results to suggestions.
 *
 * @param data - What the plugin passed to its callback.
 * @returns Suggestions with an eLoc and a name; anything else gives `[]`.
 */
export function parseMapplsPluginResults(data: unknown): GeoSuggestion[] {
  if (!Array.isArray(data)) return [];
  return data.flatMap((item: unknown) => {
    const parsed = PluginResultSchema.safeParse(item);
    if (!parsed.success) return [];
    const name = parsed.data.placeName?.trim();
    const ref = parsed.data.eLoc;
    if (!ref || !name) return [];
    const address = parsed.data.placeAddress?.trim();
    return [{ label: address ? `${name}, ${address}` : name, ref }];
  });
}

/**
 * Runs one plugin search.
 *
 * @param ns - The plugin namespace.
 * @param query - The search text.
 * @returns What the plugin passed to its callback.
 */
function runSearch(ns: MapplsNS, query: string): Promise<unknown> {
  return new Promise((resolve) => {
    new ns.search(query, { region: 'IND' }, resolve);
  });
}

/**
 * Mappls place search provider. Never throws: `suggest` gives `[]` and
 * `resolve` gives null on any failure; a misconfiguration is logged.
 *
 * @param webKey - The Mappls web (browser) key; absent means no suggestions.
 * @returns The provider.
 */
export function createMapplsPlaceSearch(webKey?: string): GeoProvider {
  return {
    async suggest(query: string, signal?: AbortSignal): Promise<GeoSuggestion[]> {
      const q = query.trim();
      if (!q || signal?.aborted) return [];
      if (!webKey) {
        console.error('Place search is misconfigured: no Mappls web key');
        return [];
      }
      try {
        await withTimeout(loadSearchPlugin(webKey));
        const ns = mapplsNs();
        if (!ns || signal?.aborted) return [];
        const data = await withTimeout(runSearch(ns, q));
        return signal?.aborted ? [] : parseMapplsPluginResults(data);
      } catch {
        return [];
      }
    },
    async resolve(suggestion: GeoSuggestion): Promise<LatLng | null> {
      if (!suggestion.ref) return null;
      try {
        const res = await fetch(`/api/geo/place?ref=${encodeURIComponent(suggestion.ref)}`);
        const parsed = PlaceBodySchema.safeParse(await res.json());
        if (!parsed.success) return null;
        const { lat, lng, error } = parsed.data;
        if (res.status === 503 && error === 'GEO_CONFIG_ERROR') {
          console.error('Place search is misconfigured; keeping the pick without a point');
          return null;
        }
        return res.ok && lat !== undefined && lng !== undefined ? { lat, lng } : null;
      } catch {
        return null;
      }
    },
  };
}
