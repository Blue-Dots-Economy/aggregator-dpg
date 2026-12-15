/**
 * Reads `MAP_PROVIDER` for the address widgets (`apps/web`); no `next/*` imports.
 * The name matches the Signals API's `MAP_PROVIDER`.
 *
 * @module apps/web/lib/geo/geo-search-settings
 */

/** Map providers a deployment can name in `MAP_PROVIDER`. */
export type MapProvider = 'leaflet' | 'google-maps' | 'mappls';

const MAP_PROVIDERS: readonly MapProvider[] = ['leaflet', 'google-maps', 'mappls'];

/** Trims a value and treats blank as absent (Helm renders unset as `""`). */
function cleaned(raw: string | undefined): string | undefined {
  return raw?.trim() || undefined;
}

/**
 * Reads `MAP_PROVIDER`.
 *
 * @param raw - The raw environment value, if any.
 * @returns The provider, or `undefined` when unset, blank or unknown.
 */
export function parseMapProvider(raw: string | undefined): MapProvider | undefined {
  const value = cleaned(raw)?.toLowerCase();
  return MAP_PROVIDERS.find((p) => p === value);
}
