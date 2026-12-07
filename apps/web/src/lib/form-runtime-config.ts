/**
 * Runtime configuration for the schema-driven form widgets (address
 * autocomplete + the reference/college picker).
 *
 * Has no `next/*` imports, so it is unit-testable.
 *
 * `getFormRuntimeConfig()` reads `process.env`; call it only from server code.
 * Client components get the value from `FormRuntimeConfigProvider`. Values are
 * not `NEXT_PUBLIC_*`, so they can change without a rebuild.
 *
 * Names and defaults match the Signals UI's `VITE_*` equivalents.
 *
 * @module apps/web/lib/form-runtime-config
 */

import { readPhoneCountries } from '@aggregator-dpg/shared-primitives/phone';
import { parseMapProvider } from './geo/geo-search-settings';

/**
 * Values the form widgets need at runtime.
 *
 * With no values set, widgets use plain text inputs and the key-less Photon
 * geocoder.
 */
export interface FormRuntimeConfig {
  /**
   * `mappls` when `MAP_PROVIDER=mappls`: suggestions come from the Mappls
   * search plugin and a pick's point from `/api/geo/place`.
   */
  geoSearch?: 'mappls';
  /**
   * Mappls web (browser) key from `MAPPLS_WEB_KEY`, set only on a Mappls
   * deployment. Served to the browser by design; restrict it by domain in the
   * Mappls console. The cloud key never comes here.
   */
  mapplsWebKey?: string;
  /**
   * Deadline in ms for loading the Mappls search plugin plus one search, from
   * `MAPPLS_SEARCH_TIMEOUT_MS`; set only on a Mappls deployment. Absent means 8000.
   */
  mapplsSearchTimeoutMs?: number;
  /**
   * Google Maps JS API browser key. Absent means Photon is used. Restrict it
   * by HTTP referrer in the Google console.
   */
  googleMapsApiKey?: string;
  /** Override for the Photon endpoint. Absent means Photon's public host. */
  photonUrl?: string;
  /**
   * Upper-case ISO 3166-1 alpha-2 country that address autocomplete is
   * restricted to, e.g. `IN`. Absent means no restriction.
   */
  geoCountry?: string;
  /**
   * Region code for the college dataset the reference picker loads
   * (`colleges-<code>.json`). Defaults to `ka`, as in Signals.
   */
  collegeDataset: string;
  /**
   * Base URL for the reference datasets. Empty means the app's own
   * `/reference/`, where a deployment mounts its ConfigMap. The datasets are
   * not in this repo. A remote host must allow CORS, since the browser fetches
   * it directly.
   */
  referenceBaseUrl?: string;
  /**
   * Countries a phone field offers, `IN:+91,GB:+44` (first is the default).
   * Absent means India only. Checked here, parsed by `parsePhoneCountries`.
   */
  phoneCountries?: string;
}

/** Region used when `COLLEGE_DATASET` is unset. Must match the Helm chart default. */
export const DEFAULT_COLLEGE_DATASET = 'ka';

let warnedNoMapplsWebKey = false;

/** Test-only: re-arms the one-time missing `MAPPLS_WEB_KEY` warning. */
export function _resetFormRuntimeConfigWarnings(): void {
  warnedNoMapplsWebKey = false;
}

/**
 * Trims an environment value and treats blank as absent.
 *
 * Helm renders an unset value as `""`, which must not count as configured.
 *
 * @param raw - The raw environment value, if any.
 * @returns The trimmed value, or `undefined` when unset or blank.
 */
function cleaned(raw: string | undefined): string | undefined {
  const trimmed = raw?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : undefined;
}

/**
 * Normalises a country setting to an upper-case ISO 3166-1 alpha-2 code.
 *
 * @param raw - The raw environment value, if any.
 * @returns The code, or `undefined` when unset, blank, or not two letters.
 */
function countryCode(raw: string | undefined): string | undefined {
  const code = cleaned(raw)?.toUpperCase();
  return code && /^[A-Z]{2}$/.test(code) ? code : undefined;
}

/**
 * `PHONE_COUNTRIES`, or `undefined` when unset or invalid (logged; the portal falls back to India).
 *
 * @returns The configured list, unchanged, when it parses.
 */
function readPhoneCountriesSetting(): string | undefined {
  const configured = cleaned(process.env.PHONE_COUNTRIES);
  const phoneCheck = readPhoneCountries(configured);
  if (!phoneCheck.ok) {
    // The api and worker refuse to start on this; the portal falls back to India.
    console.error('[formRuntimeConfig] PHONE_COUNTRIES ignored:', phoneCheck.error.message);
  }
  return phoneCheck.ok ? configured : undefined;
}

/**
 * The Mappls browser settings, read only on a Mappls deployment; invalid values are logged.
 *
 * @param mapProvider - The deployment's map provider.
 * @returns The web key and plugin search timeout, each when set and valid.
 */
function readMapplsSettings(mapProvider: ReturnType<typeof parseMapProvider>): {
  mapplsWebKey?: string;
  mapplsSearchTimeoutMs?: number;
} {
  if (mapProvider !== 'mappls') return {};
  const mapplsWebKey = cleaned(process.env.MAPPLS_WEB_KEY);
  if (!mapplsWebKey && !warnedNoMapplsWebKey) {
    warnedNoMapplsWebKey = true;
    console.warn('[formRuntimeConfig] MAP_PROVIDER=mappls but MAPPLS_WEB_KEY is not set');
  }
  const rawSearchTimeout = cleaned(process.env.MAPPLS_SEARCH_TIMEOUT_MS);
  const searchTimeout = Number(rawSearchTimeout);
  const validTimeout = Number.isInteger(searchTimeout) && searchTimeout > 0;
  if (rawSearchTimeout && !validTimeout) {
    console.error('[formRuntimeConfig] MAPPLS_SEARCH_TIMEOUT_MS ignored: not a positive integer');
  }
  return {
    ...(mapplsWebKey ? { mapplsWebKey } : {}),
    ...(validTimeout ? { mapplsSearchTimeoutMs: searchTimeout } : {}),
  };
}

/**
 * Resolves the form widgets' runtime configuration from the environment.
 *
 * Server-only. Publish the result through {@link FormRuntimeConfigProvider}.
 *
 * @returns The resolved configuration, with `collegeDataset` always populated.
 */
export function getFormRuntimeConfig(): FormRuntimeConfig {
  const mapProvider = parseMapProvider(process.env.MAP_PROVIDER);
  if (cleaned(process.env.MAP_PROVIDER) && !mapProvider) {
    console.error('[formRuntimeConfig] MAP_PROVIDER ignored: not leaflet, google-maps or mappls');
  }
  const googleMapsApiKey =
    mapProvider === 'mappls' || mapProvider === 'leaflet'
      ? undefined
      : cleaned(process.env.GOOGLE_MAPS_API_KEY);
  const photonUrl = cleaned(process.env.PHOTON_URL);
  const geoCountry = countryCode(process.env.GEO_COUNTRY);
  const referenceBaseUrl = cleaned(process.env.REFERENCE_BASE_URL);
  const phoneCountries = readPhoneCountriesSetting();
  const { mapplsWebKey, mapplsSearchTimeoutMs } = readMapplsSettings(mapProvider);
  return {
    ...(mapProvider === 'mappls' ? { geoSearch: 'mappls' as const } : {}),
    ...(mapplsWebKey ? { mapplsWebKey } : {}),
    ...(mapplsSearchTimeoutMs ? { mapplsSearchTimeoutMs } : {}),
    ...(googleMapsApiKey ? { googleMapsApiKey } : {}),
    ...(photonUrl ? { photonUrl } : {}),
    ...(geoCountry ? { geoCountry } : {}),
    ...(referenceBaseUrl ? { referenceBaseUrl } : {}),
    ...(phoneCountries ? { phoneCountries } : {}),
    collegeDataset: cleaned(process.env.COLLEGE_DATASET) ?? DEFAULT_COLLEGE_DATASET,
  };
}
