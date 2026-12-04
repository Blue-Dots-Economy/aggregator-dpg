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

/** Retries after a network error or 5xx, besides the first attempt. */
const MAX_RETRIES = 1;

/**
 * Calls Mappls with a deadline, retrying after a network error or 5xx.
 *
 * @param retriesLeft - Retries still allowed.
 * @throws {UpstreamError} `UPSTREAM_TIMEOUT` past the deadline, or the network error once retries run out.
 */
async function callMappls(
  url: URL,
  timeoutMs: number,
  retriesLeft: number = MAX_RETRIES,
): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
  } catch (err) {
    if ((err instanceof Error || err instanceof DOMException) && err.name === 'TimeoutError') {
      throw new UpstreamError('mappls timed out', { code: 'UPSTREAM_TIMEOUT', cause: err });
    }
    if (retriesLeft <= 0) throw new UpstreamError('mappls unreachable', { cause: err });
    return retryAfterBackoff(url, timeoutMs, retriesLeft);
  }
  if (res.status >= 500 && retriesLeft > 0) return retryAfterBackoff(url, timeoutMs, retriesLeft);
  return res;
}

/** Waits the backoff, then makes the next attempt. */
async function retryAfterBackoff(
  url: URL,
  timeoutMs: number,
  retriesLeft: number,
): Promise<Response> {
  await new Promise((r) => setTimeout(r, RETRY_BACKOFF_MS));
  return callMappls(url, timeoutMs, retriesLeft - 1);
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
