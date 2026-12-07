/**
 * Server-side settings for the map provider and the Mappls coordinates
 * route (`/api/geo/place`). Part of `apps/web`.
 *
 * Has no `next/*` imports, so it is unit-testable. Names match the Signals
 * API's `MAP_PROVIDER` / `MAP_PROVIDER_API_KEY`.
 *
 * @module apps/web/lib/geo/geo-search-settings
 */

/** Map providers a deployment can name in `MAP_PROVIDER`. */
export type MapProvider = 'leaflet' | 'google-maps' | 'mappls';

const MAP_PROVIDERS: readonly MapProvider[] = ['leaflet', 'google-maps', 'mappls'];

/** Defaults when the matching variable is unset or invalid. */
export const GEO_SEARCH_DEFAULTS = {
  perMinute: 60,
  timeoutMs: 4_000,
  placeCacheTtlSec: 2_592_000,
  placeNegativeTtlSec: 3_600,
} as const;

/** Settings the `/api/geo/place` route reads. */
export interface GeoSearchSettings {
  /** True when `MAP_PROVIDER=mappls`; the route answers 404 otherwise. */
  mappls: boolean;
  /** Mappls cloud key. Never sent to the browser. */
  apiKey?: string;
  /** Why Mappls cannot be used as configured, or absent when it can. */
  configProblem?: string;
  /** Provider calls allowed per caller IP per minute. */
  perMinute: number;
  /** Provider calls allowed per UTC day for the whole deployment; unset means no cap. */
  dailyCap?: number | undefined;
  /** Deadline for one provider call. */
  timeoutMs: number;
  /** Seconds a resolved point stays cached; 0 disables. */
  placeCacheTtlSec: number;
  /** Seconds an unknown ref stays cached as not-found; 0 disables. */
  placeNegativeTtlSec: number;
}

/** Trims a value and treats blank as absent (Helm renders unset as `""`). */
function cleaned(raw: string | undefined): string | undefined {
  return raw?.trim() || undefined;
}

/** A positive whole number from `raw`, else undefined (unset, blank or invalid). */
function optionalPositiveInt(raw: string | undefined): number | undefined {
  const n = Number(cleaned(raw));
  return Number.isInteger(n) && n > 0 ? n : undefined;
}

/** A positive whole number from `raw`, else `fallback`. */
function positiveInt(raw: string | undefined, fallback: number): number {
  const n = Number(cleaned(raw));
  return Number.isInteger(n) && n > 0 ? n : fallback;
}

/** A whole number, 0 or more, from `raw`, else `fallback`. */
function nonNegativeInt(raw: string | undefined, fallback: number): number {
  const value = cleaned(raw);
  const n = value === undefined ? Number.NaN : Number(value);
  return Number.isInteger(n) && n >= 0 ? n : fallback;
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

/**
 * Resolves the place search settings from the environment.
 *
 * @param env - The environment to read; defaults to `process.env`.
 * @returns The settings, with `configProblem` set when Mappls is chosen but unusable.
 */
export function readGeoSearchSettings(
  env: Readonly<Record<string, string | undefined>> = process.env,
): GeoSearchSettings {
  const mappls = parseMapProvider(env.MAP_PROVIDER) === 'mappls';
  const apiKey = cleaned(env.MAP_PROVIDER_API_KEY);
  const configProblem = mappls && !apiKey ? 'MAP_PROVIDER_API_KEY is not set' : undefined;
  return {
    mappls,
    ...(apiKey ? { apiKey } : {}),
    ...(configProblem ? { configProblem } : {}),
    perMinute: positiveInt(env.GEO_PLACE_PER_MINUTE, GEO_SEARCH_DEFAULTS.perMinute),
    dailyCap: optionalPositiveInt(env.GEO_PLACE_DAILY_CAP),
    timeoutMs: positiveInt(env.GEO_PLACE_TIMEOUT_MS, GEO_SEARCH_DEFAULTS.timeoutMs),
    placeCacheTtlSec: nonNegativeInt(
      env.GEO_PLACE_CACHE_TTL_SECONDS,
      GEO_SEARCH_DEFAULTS.placeCacheTtlSec,
    ),
    placeNegativeTtlSec: nonNegativeInt(
      env.GEO_PLACE_NEGATIVE_TTL_SECONDS,
      GEO_SEARCH_DEFAULTS.placeNegativeTtlSec,
    ),
  };
}

let memo: GeoSearchSettings | null = null;

/**
 * The settings read once per process, as configuration discipline requires.
 *
 * @returns The memoised settings.
 */
export function getGeoSearchSettings(): GeoSearchSettings {
  memo ??= readGeoSearchSettings();
  return memo;
}

/** Test-only: forgets the memoised settings. */
export function _resetGeoSearchSettings(): void {
  memo = null;
}
