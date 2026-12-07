/**
 * Unit tests for the map provider and place search settings (#1232).
 */
import { describe, it, expect } from 'vitest';
import {
  GEO_SEARCH_DEFAULTS,
  parseMapProvider,
  readGeoSearchSettings,
} from '@/lib/geo/geo-search-settings';

describe('parseMapProvider', () => {
  it('reads the three providers, case-insensitively', () => {
    expect(parseMapProvider(' Mappls ')).toBe('mappls');
    expect(parseMapProvider('google-maps')).toBe('google-maps');
    expect(parseMapProvider('leaflet')).toBe('leaflet');
  });

  it('reads blank or unknown as unset', () => {
    expect(parseMapProvider(undefined)).toBeUndefined();
    expect(parseMapProvider('')).toBeUndefined();
    expect(parseMapProvider('bing')).toBeUndefined();
  });
});

describe('readGeoSearchSettings', () => {
  it('is off, with defaults, when MAP_PROVIDER is not mappls', () => {
    expect(readGeoSearchSettings({})).toEqual({ mappls: false, ...GEO_SEARCH_DEFAULTS });
  });

  it('is ready with a key', () => {
    const s = readGeoSearchSettings({
      MAP_PROVIDER: 'mappls',
      MAP_PROVIDER_API_KEY: ' key ',
      GEO_PLACE_PER_MINUTE: '10',
      GEO_PLACE_DAILY_CAP: '500',
      GEO_PLACE_TIMEOUT_MS: '2000',
    });
    expect(s).toEqual({
      mappls: true,
      apiKey: 'key',
      perMinute: 10,
      dailyCap: 500,
      timeoutMs: 2000,
      placeCacheTtlSec: GEO_SEARCH_DEFAULTS.placeCacheTtlSec,
      placeNegativeTtlSec: GEO_SEARCH_DEFAULTS.placeNegativeTtlSec,
    });
  });

  it('reads the place cache TTLs, with 0 turning caching off', () => {
    const s = readGeoSearchSettings({
      GEO_PLACE_CACHE_TTL_SECONDS: '0',
      GEO_PLACE_NEGATIVE_TTL_SECONDS: '120',
    });
    expect(s.placeCacheTtlSec).toBe(0);
    expect(s.placeNegativeTtlSec).toBe(120);
    const bad = readGeoSearchSettings({
      GEO_PLACE_CACHE_TTL_SECONDS: '-1',
      GEO_PLACE_NEGATIVE_TTL_SECONDS: ' ',
    });
    expect(bad.placeCacheTtlSec).toBe(GEO_SEARCH_DEFAULTS.placeCacheTtlSec);
    expect(bad.placeNegativeTtlSec).toBe(GEO_SEARCH_DEFAULTS.placeNegativeTtlSec);
  });

  it('names the problem when the key is missing', () => {
    expect(readGeoSearchSettings({ MAP_PROVIDER: 'mappls' }).configProblem).toBe(
      'MAP_PROVIDER_API_KEY is not set',
    );
  });

  it('falls back to the defaults for invalid limits', () => {
    const s = readGeoSearchSettings({ GEO_PLACE_PER_MINUTE: '0', GEO_PLACE_DAILY_CAP: 'x' });
    expect(s.perMinute).toBe(GEO_SEARCH_DEFAULTS.perMinute);
    expect(s.dailyCap).toBe(GEO_SEARCH_DEFAULTS.dailyCap);
  });

  it('defaults the daily cap to 20000 when unset or blank', () => {
    expect(readGeoSearchSettings({}).dailyCap).toBe(20_000);
    expect(readGeoSearchSettings({ GEO_PLACE_DAILY_CAP: ' ' }).dailyCap).toBe(20_000);
    expect(readGeoSearchSettings({ GEO_PLACE_DAILY_CAP: '-5' }).dailyCap).toBe(20_000);
  });
});
