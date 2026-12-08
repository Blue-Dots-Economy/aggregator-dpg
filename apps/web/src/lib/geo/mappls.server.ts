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
import { logger } from '../logger';
import type { LatLng } from './types';

const PLACE_DETAILS_URL = 'https://place.mappls.com/O2O/entity/place-details';

/** A Mappls error body; only `error` is read. */
const ErrorBodySchema = z.object({ error: z.string() });

/** A Mappls place-details body; only the coordinates are read. */
const PlaceDetailsSchema = z.object({ latitude: z.unknown(), longitude: z.unknown() });

/** A number, or a numeric string, as a finite number. */
function toNumber(v: unknown): number | undefined {
  const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof n === 'number' && Number.isFinite(n) ? n : undefined;
}

/** Calls per lookup, the first included. */
const MAX_ATTEMPTS = 2;

/** Wait before the first retry; doubles for each later one. */
const RETRY_BASE_BACKOFF_MS = 250;

/** A rate limit or a server fault, worth another attempt. */
function isTransientStatus(status: number): boolean {
  return status === 429 || status >= 500;
}

/** A failed fetch as an `UpstreamError`, `UPSTREAM_TIMEOUT` past the deadline. */
function fetchFailure(err: unknown): UpstreamError {
  if ((err instanceof Error || err instanceof DOMException) && err.name === 'TimeoutError') {
    return new UpstreamError('mappls timed out', { code: 'UPSTREAM_TIMEOUT', cause: err });
  }
  return new UpstreamError('mappls unreachable', { cause: err });
}

/**
 * Calls Mappls with a deadline, retrying a timeout, network error, 429 or 5xx
 * with exponential backoff.
 *
 * @returns The last response; a transient status is returned once attempts run out.
 * @throws {UpstreamError} `UPSTREAM_TIMEOUT` or the network error once attempts run out.
 */
async function callMappls(url: URL, timeoutMs: number): Promise<Response> {
  for (let attempt = 1; ; attempt += 1) {
    const last = attempt >= MAX_ATTEMPTS;
    let failure: string;
    try {
      const res = await fetch(url, { signal: AbortSignal.timeout(timeoutMs), cache: 'no-store' });
      if (last || !isTransientStatus(res.status)) return res;
      failure = `http ${res.status}`;
    } catch (err) {
      const upstream = fetchFailure(err);
      if (last) throw upstream;
      failure = upstream.message;
    }
    logger.warn({ operation: 'mappls.call', status: 'failure', error: failure, attempt });
    await new Promise((r) => setTimeout(r, RETRY_BASE_BACKOFF_MS * 2 ** (attempt - 1))); // NOSONAR typescript:S9382 — retries wait their backoff in turn
  }
}

/**
 * Rejects a refused key or a spent quota; neither is retried or read as not-found.
 *
 * @throws {ConfigError} On 401, or a 400 whose body names the token.
 * @throws {UpstreamError} `UPSTREAM_QUOTA` on 403, Mappls' hourly/daily transaction limit.
 */
async function assertKeyAccepted(res: Response, api: string): Promise<void> {
  if (res.status === 401) {
    throw new ConfigError(`mappls ${api}: key refused (http 401)`);
  }
  if (res.status === 403) {
    throw new UpstreamError(`mappls ${api}: hourly/daily transaction limit reached (http 403)`, {
      code: 'UPSTREAM_QUOTA',
    });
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
 * @returns The point, or null when Mappls does not know the eLoc (204 or 404).
 * @throws {ConfigError} The key is refused or returns no coordinates.
 * @throws {UpstreamError} Timeout, network error, or any other status, a non-token 400 included.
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
  if (res.status === 204 || res.status === 404) return null;
  if (!res.ok) throw new UpstreamError(`mappls place details http ${res.status}`);
  return parseMapplsPlaceDetails(await res.json());
}
