/**
 * The address search provider for the location widgets, built from the form
 * runtime config. Part of `apps/web`.
 *
 * @module apps/web/components/forms/custom-widgets/use-geo-provider
 */
import * as React from 'react';
import { getGeoProvider } from '@/lib/geo/provider';
import { useFormRuntimeConfig } from '@/lib/FormRuntimeConfigProvider';
import type { GeoProvider } from '@/lib/geo/types';

/**
 * Returns the deployment's geo provider, rebuilt only when its settings change.
 *
 * @returns The provider and whether it is Mappls (which needs its attribution shown).
 */
export function useGeoProvider(): { provider: GeoProvider; mappls: boolean } {
  const {
    geoSearch,
    mapplsWebKey,
    mapplsSearchTimeoutMs,
    googleMapsApiKey,
    photonUrl,
    geoCountry,
  } = useFormRuntimeConfig();
  const provider = React.useMemo(
    () =>
      getGeoProvider({
        ...(geoSearch ? { geoSearch } : {}),
        ...(mapplsWebKey ? { mapplsWebKey } : {}),
        ...(mapplsSearchTimeoutMs ? { mapplsSearchTimeoutMs } : {}),
        ...(googleMapsApiKey ? { googleMapsApiKey } : {}),
        ...(photonUrl ? { photonUrl } : {}),
        ...(geoCountry ? { country: geoCountry } : {}),
      }),
    [geoSearch, mapplsWebKey, mapplsSearchTimeoutMs, googleMapsApiKey, photonUrl, geoCountry],
  );
  return { provider, mappls: geoSearch === 'mappls' };
}
