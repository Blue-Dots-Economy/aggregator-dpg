/**
 * Unit tests for the map provider setting (#1232).
 */
import { describe, it, expect } from 'vitest';
import { parseMapProvider } from '@/lib/geo/geo-search-settings';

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
