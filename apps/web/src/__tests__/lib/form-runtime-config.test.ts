/**
 * Unit tests for the form widgets' runtime configuration reader.
 *
 * The behaviour worth pinning is how "unconfigured" is represented. Helm renders
 * an unset chart value as `""` rather than omitting the variable, so treating a
 * blank string as configured would hand the widgets an empty Maps key and an
 * empty reference base URL — a broken autocomplete instead of the intended
 * graceful fallback to a plain text input.
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  getFormRuntimeConfig,
  DEFAULT_COLLEGE_DATASET,
  _resetFormRuntimeConfigWarnings,
} from '@/lib/form-runtime-config';

const KEYS = [
  'GOOGLE_MAPS_API_KEY',
  'PHOTON_URL',
  'COLLEGE_DATASET',
  'REFERENCE_BASE_URL',
  'GEO_COUNTRY',
  'PHONE_COUNTRIES',
  'MAP_PROVIDER',
  'MAPPLS_WEB_KEY',
  'MAPPLS_SEARCH_TIMEOUT_MS',
] as const;

afterEach(() => {
  for (const key of KEYS) delete process.env[key];
});

describe('getFormRuntimeConfig', () => {
  it('reads GEO_COUNTRY as an upper-case ISO code (signals-dpg#785)', () => {
    process.env.GEO_COUNTRY = ' in ';
    expect(getFormRuntimeConfig().geoCountry).toBe('IN');
  });

  it('omits geoCountry when GEO_COUNTRY is unset, blank, or not a two-letter code', () => {
    expect(getFormRuntimeConfig()).not.toHaveProperty('geoCountry');
    process.env.GEO_COUNTRY = '';
    expect(getFormRuntimeConfig()).not.toHaveProperty('geoCountry');
    process.env.GEO_COUNTRY = 'India';
    expect(getFormRuntimeConfig()).not.toHaveProperty('geoCountry');
  });

  it('passes PHONE_COUNTRIES through trimmed, and omits it when blank', () => {
    expect(getFormRuntimeConfig()).not.toHaveProperty('phoneCountries');
    process.env.PHONE_COUNTRIES = ' ';
    expect(getFormRuntimeConfig()).not.toHaveProperty('phoneCountries');
    process.env.PHONE_COUNTRIES = ' IN:+91,GB:+44 ';
    expect(getFormRuntimeConfig().phoneCountries).toBe('IN:+91,GB:+44');
  });

  it('drops a bad PHONE_COUNTRIES, so the forms fall back to India instead of failing', () => {
    for (const bad of ['IN=+91,GB:+44', 'GB:+91', 'IN:+91,']) {
      process.env.PHONE_COUNTRIES = bad;
      expect(getFormRuntimeConfig().phoneCountries).toBeUndefined();
    }
  });

  it('reads every configured value', () => {
    process.env.GOOGLE_MAPS_API_KEY = 'maps-key-123';
    process.env.PHOTON_URL = 'https://photon.internal';
    process.env.COLLEGE_DATASET = 'up';
    process.env.REFERENCE_BASE_URL = 'https://cdn.example/reference/';

    expect(getFormRuntimeConfig()).toEqual({
      googleMapsApiKey: 'maps-key-123',
      photonUrl: 'https://photon.internal',
      collegeDataset: 'up',
      referenceBaseUrl: 'https://cdn.example/reference/',
    });
  });

  it('omits optional keys entirely when unset, rather than setting them undefined', () => {
    // Absence, not a present-but-undefined property: the widgets spread this
    // object into a provider config, and `exactOptionalPropertyTypes` makes the
    // distinction a real one rather than a stylistic preference.
    const config = getFormRuntimeConfig();

    expect(config).not.toHaveProperty('googleMapsApiKey');
    expect(config).not.toHaveProperty('photonUrl');
    expect(config).not.toHaveProperty('referenceBaseUrl');
  });

  it('treats a blank value as unset — the shape Helm renders for an unset chart value', () => {
    process.env.GOOGLE_MAPS_API_KEY = '';
    process.env.REFERENCE_BASE_URL = '   ';

    const config = getFormRuntimeConfig();

    expect(config).not.toHaveProperty('googleMapsApiKey');
    expect(config).not.toHaveProperty('referenceBaseUrl');
  });

  it('trims surrounding whitespace off a real value', () => {
    process.env.GOOGLE_MAPS_API_KEY = '  maps-key-123  ';

    expect(getFormRuntimeConfig().googleMapsApiKey).toBe('maps-key-123');
  });

  it('defaults the college region when unset', () => {
    expect(getFormRuntimeConfig().collegeDataset).toBe(DEFAULT_COLLEGE_DATASET);
  });

  it('defaults the college region when set blank', () => {
    process.env.COLLEGE_DATASET = '';

    expect(getFormRuntimeConfig().collegeDataset).toBe(DEFAULT_COLLEGE_DATASET);
  });

  it('always populates collegeDataset, so callers never build a "colleges-undefined" id', () => {
    expect(typeof getFormRuntimeConfig().collegeDataset).toBe('string');
    expect(getFormRuntimeConfig().collegeDataset.length).toBeGreaterThan(0);
  });

  it('selects Mappls search with its web key and hides the Google key on MAP_PROVIDER=mappls (#1232)', () => {
    process.env.MAP_PROVIDER = 'mappls';
    process.env.MAPPLS_WEB_KEY = ' web-key ';
    process.env.GOOGLE_MAPS_API_KEY = 'maps-key-123';

    const config = getFormRuntimeConfig();

    expect(config).toMatchObject({ geoSearch: 'mappls', mapplsWebKey: 'web-key' });
    expect(config).not.toHaveProperty('googleMapsApiKey');
  });

  it('publishes MAPPLS_SEARCH_TIMEOUT_MS on Mappls only, and ignores a bad value', () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.MAPPLS_SEARCH_TIMEOUT_MS = ' 12000 ';
    expect(getFormRuntimeConfig()).not.toHaveProperty('mapplsSearchTimeoutMs');
    process.env.MAP_PROVIDER = 'mappls';
    expect(getFormRuntimeConfig().mapplsSearchTimeoutMs).toBe(12000);
    process.env.MAPPLS_SEARCH_TIMEOUT_MS = 'soon';
    expect(getFormRuntimeConfig()).not.toHaveProperty('mapplsSearchTimeoutMs');
    expect(error).toHaveBeenCalledWith(
      '[formRuntimeConfig] MAPPLS_SEARCH_TIMEOUT_MS ignored: not a positive integer',
    );
    error.mockRestore();
  });

  it('does not publish the Mappls web key off Mappls', () => {
    process.env.MAPPLS_WEB_KEY = 'web-key';
    expect(getFormRuntimeConfig()).not.toHaveProperty('mapplsWebKey');
  });

  it('uses Photon on MAP_PROVIDER=leaflet and Google on google-maps', () => {
    process.env.GOOGLE_MAPS_API_KEY = 'maps-key-123';
    process.env.MAP_PROVIDER = 'leaflet';
    expect(getFormRuntimeConfig()).not.toHaveProperty('googleMapsApiKey');
    process.env.MAP_PROVIDER = 'google-maps';
    expect(getFormRuntimeConfig().googleMapsApiKey).toBe('maps-key-123');
  });

  it("keeps today's rule for an unknown MAP_PROVIDER, and says so", () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    process.env.MAP_PROVIDER = 'bing';
    process.env.GOOGLE_MAPS_API_KEY = 'maps-key-123';

    expect(getFormRuntimeConfig()).toMatchObject({ googleMapsApiKey: 'maps-key-123' });
    expect(getFormRuntimeConfig()).not.toHaveProperty('geoSearch');
    expect(error).toHaveBeenCalled();
    error.mockRestore();
  });

  it('warns once on the server when MAP_PROVIDER=mappls has no MAPPLS_WEB_KEY', () => {
    _resetFormRuntimeConfigWarnings();
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    process.env.MAP_PROVIDER = 'mappls';
    process.env.MAPPLS_WEB_KEY = ' ';

    expect(getFormRuntimeConfig()).not.toHaveProperty('mapplsWebKey');
    getFormRuntimeConfig();

    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
});
