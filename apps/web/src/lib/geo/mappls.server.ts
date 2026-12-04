/**
 * Mappls (MapmyIndia) coordinates lookup for the `/api/geo/place` route. Part
 * of `apps/web`; server-only, since it needs the cloud key.
 *
 * Ported from the Signals API's `services/geocoding/mappls.ts`.
 *
 * @module apps/web/lib/geo/mappls.server
 */
import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { z } from 'zod';
import type { LatLng } from './types';

const PLACE_DETAILS_URL = 'https://place.mappls.com/O2O/entity/place-details';

/** A Mappls error body; only `error` is read. */
const ErrorBodySchema = z.object({ error: z.string() });

/** A Mappls place-details body; only the coordinates are read. */
const PlaceDetailsSchema = z.object({ latitude: z.unknown(), longitude: z.unknown() });

/** Wait before the one retry of a transient failure. */
const RETRY_BACKOFF_MS = 250;

/** A number, or a numeric string, as a finite number. */
function toNumber(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/**
 * Calls Mappls with a deadline, retrying once after a network error or 5xx.
 *
 * @throws {UpstreamError} `UPSTREAM_TIMEOUT` past the deadline, or the network error after the retry.
 */
async function callMappls(url: URL, timeoutMs: number): Promise<Response> {
  for (let attempt = 0; ; attempt += 1) {
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      if (res.status < 500 || attempt > 0) return res;
    } catch (err) {
      if ((err instanceof Error || err instanceof DOMException) && err.name === 'TimeoutError') {
        throw new UpstreamError('mappls timed out', { code: 'UPSTREAM_TIMEOUT', cause: err });
      }
      if (attempt > 0) throw new UpstreamError('mappls unreachable', { cause: err });
    }
    await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
  }
}

/**
 * Rejects a refused key: a configuration fault, never retried or read as not-found.
 *
 * @throws {ConfigError} On 401/403, or a 400 whose body names the token.
 */
async function assertKeyAccepted(res: Response, api: string): Promise<void> {
  if (res.status === 401 || res.status === 403) {
    throw new ConfigError(`mappls ${api}: key refused (http ${res.status})`);
  }
  if (res.status === 400) {
    const body = ErrorBodySchema.safeParse(
      await res
        .clone()
        .json()
        .catch(() => null),
    );
    if (body.success && /token/i.test(body.data.error)) {
      throw new ConfigError(`mappls ${api}: key refused`);
    }
  }
}

/**
 * Maps a Mappls place-details body to a point.
 *
 * @param json - The response body.
 * @returns The point.
 * @throws {ConfigError} No coordinates (missing or `RESTRICTED`): the key lacks the coordinates add-on.
 */
export function parseMapplsPlaceDetails(json: unknown): LatLng {
  const d = PlaceDetailsSchema.safeParse(json);
  const lat = d.success ? toNumber(d.data.latitude) : undefined;
  const lng = d.success ? toNumber(d.data.longitude) : undefined;
  if (lat === undefined || lng === undefined) {
    throw new ConfigError('mappls place details returned no coordinates');
  }
  return { lat, lng };
}

/**
 * The point of a picked suggestion.
 *
 * @param ref - The suggestion's eLoc.
 * @param apiKey - The Mappls cloud key.
 * @param timeoutMs - Deadline for one call.
 * @returns The point, or null when Mappls does not know the eLoc.
 * @throws {ConfigError} The key is refused or returns no coordinates.
 * @throws {UpstreamError} Timeout, network error or an unexpected status.
 */
export async function placeWithMappls(
  ref: string,
  apiKey: string,
  timeoutMs: number,
): Promise<LatLng | null> {
  const url = new URL(`${PLACE_DETAILS_URL}/${encodeURIComponent(ref)}`);
  url.searchParams.set('access_token', apiKey);
  const res = await callMappls(url, timeoutMs);
  await assertKeyAccepted(res, 'place details');
  if (res.status === 204 || res.status === 400 || res.status === 404) return null;
  if (!res.ok) throw new UpstreamError(`mappls place details http ${res.status}`);
  return parseMapplsPlaceDetails(await res.json());
}
