/**
 * Handler behind `GET /api/geo/place`: the point of a picked Mappls
 * suggestion, for signed-in, same-site callers. Part of `apps/web`;
 * server-only.
 *
 * Mirrors the Signals API's `/v1/geo/place` contract.
 *
 * @module apps/web/lib/geo/geo-search.server
 */
import { NextResponse, type NextRequest } from 'next/server';
import {
  ConfigError,
  UpstreamError,
  errorMessage,
  errorType,
} from '@aggregator-dpg/shared-primitives/errors';
import { unauthorizedResponse } from '../bff-errors';
import { invalidQueryResponse } from '../bff-input';
import { clientIp } from '../client-ip';
import { SESSION_COOKIE } from '../cookies';
import { logger, pickRequestId } from '../logger';
import { isCrossSiteRead } from '../same-origin';
import { getSessionStore } from '../session';
import { getRedisClient } from '../session/redis-client';
import { admitGeoCall, type GeoBudgetVerdict } from './geo-budget.server';
import { cachePlace, readCachedPlace, type CachedPlace } from './geo-place-cache.server';
import { getGeoSearchSettings, type GeoSearchSettings } from './geo-search-settings';
import { placeWithMappls } from './mappls.server';
import type { LatLng } from './types';

const ELOC_RE = /^[A-Za-z0-9]{6,10}$/;

/** Deadline for one Redis step (cache read, admission, cache write); past it the step counts as a Redis failure. */
export const GEO_REDIS_DEADLINE_MS = 500;

let loggedConfigProblem = false;

/** Test-only: re-arms the one-time misconfiguration log. */
export function _resetGeoPlaceConfigLog(): void {
  loggedConfigProblem = false;
}

/** A refusal sent as `{ error, message }`. */
interface Fail {
  status: 403 | 404 | 429 | 503;
  error: string;
  message: string;
}

const NOT_AVAILABLE: Fail = {
  status: 404,
  error: 'GEO_PLACE_NOT_AVAILABLE',
  message: 'Place lookup through this app is not used by this deployment',
};
const CROSS_SITE: Fail = {
  status: 403,
  error: 'CROSS_SITE_REJECTED',
  message: 'Place lookup is only available to this site',
};
const CONFIG_ERROR: Fail = {
  status: 503,
  error: 'GEO_CONFIG_ERROR',
  message: 'Place search is misconfigured',
};
const UNAVAILABLE: Fail = {
  status: 503,
  error: 'GEOCODER_UNAVAILABLE',
  message: 'Place search is temporarily unavailable; retry later',
};

/** Sends a refusal, never cached. */
function send(f: Fail): NextResponse {
  return NextResponse.json(
    { error: f.error, message: f.message },
    { status: f.status, headers: { 'cache-control': 'no-store' } },
  );
}

/** Sends a success body, never cached. */
function ok(body: unknown): NextResponse {
  return NextResponse.json(body, { headers: { 'cache-control': 'no-store' } });
}

/** Checks the Mappls deployment is configured; logs a misconfiguration once per process. */
function readiness(settings: GeoSearchSettings): Fail | null {
  if (settings.configProblem || !settings.apiKey) {
    if (loggedConfigProblem) return CONFIG_ERROR;
    loggedConfigProblem = true;
    logger.error({
      operation: 'geo.place',
      status: 'failure',
      error: settings.configProblem ?? 'MAP_PROVIDER_API_KEY is not set',
      error_type: 'ConfigError',
    });
    return CONFIG_ERROR;
  }
  return null;
}

/** Rejects with `UPSTREAM_TIMEOUT` when `work` outlasts {@link GEO_REDIS_DEADLINE_MS}. */
async function withinDeadline<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(new UpstreamError('redis timed out', { code: 'UPSTREAM_TIMEOUT' })),
      GEO_REDIS_DEADLINE_MS,
    );
  });
  try {
    return await Promise.race([work, deadline]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Runs one Redis step under the deadline; any failure is logged and yields `fallback`.
 *
 * @param operation - The step's log name.
 * @param step - The Redis work.
 * @param fallback - The result when Redis fails or is too slow.
 */
async function redisStep<T>(
  operation: string,
  step: (redis: ReturnType<typeof getRedisClient>) => Promise<T>,
  fallback: T,
): Promise<T> {
  try {
    return await withinDeadline(step(getRedisClient()));
  } catch (err) {
    logger.warn({
      operation,
      status: 'skipped',
      error: errorMessage(err),
      error_type: errorType(err),
    });
    return fallback;
  }
}

/** True when the request carries a live session cookie. */
async function signedIn(req: NextRequest): Promise<boolean> {
  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  return sid !== undefined && (await getSessionStore().get(sid)).ok;
}

/** Counts the call against the caller's limit and the daily cap; refuses when Redis cannot count it. */
async function admit(req: NextRequest, settings: GeoSearchSettings): Promise<Fail | null> {
  let verdict: GeoBudgetVerdict;
  try {
    verdict = await withinDeadline(admitGeoCall(getRedisClient(), clientIp(req.headers), settings));
  } catch (err) {
    logger.warn({
      operation: 'geo.admitGeoCall',
      status: 'failure',
      error: errorMessage(err),
      error_type: errorType(err),
    });
    return UNAVAILABLE;
  }
  if (verdict === 'rate_limited') {
    return {
      status: 429,
      error: 'RATE_LIMITED',
      message: 'Too many place lookups; try again shortly',
    };
  }
  return verdict === 'cap_reached' ? UNAVAILABLE : null;
}

/** The answer for a resolved point, or for a ref Mappls does not know. */
function placeResponse(point: LatLng | null): NextResponse {
  if (point) return ok(point);
  return send({ status: 404, error: 'LOCATION_NOT_RESOLVED', message: 'No place with this id' });
}

/**
 * `GET /api/geo/place?ref=`: the point `{ lat, lng }` of a suggestion's eLoc.
 *
 * @param req - The request.
 * @returns 200, 400 for a bad ref, 401 without a session, or a `{ error, message }` refusal.
 */
export async function geoPlaceResponse(req: NextRequest): Promise<NextResponse> {
  const settings = getGeoSearchSettings();
  if (!settings.mappls) return send(NOT_AVAILABLE);
  if (isCrossSiteRead(req)) return send(CROSS_SITE);
  if (!(await signedIn(req))) return unauthorizedResponse();
  const notReady = readiness(settings);
  if (notReady) return send(notReady);
  const ref = req.nextUrl.searchParams.get('ref') ?? '';
  if (!ELOC_RE.test(ref)) return invalidQueryResponse();
  const log = logger.child({ reqId: pickRequestId(req.headers), operation: 'geo.place' });
  const cacheOn = settings.placeCacheTtlSec > 0 || settings.placeNegativeTtlSec > 0;
  const cached = cacheOn
    ? await redisStep<CachedPlace | undefined>(
        'geo.place.cacheRead',
        (redis) => readCachedPlace(redis, ref),
        undefined,
      )
    : undefined;
  if (cached) {
    log.info({ status: 'success', cache: 'hit', resolved: cached.point !== null });
    return placeResponse(cached.point);
  }
  const refused = await admit(req, settings);
  if (refused) return send(refused);
  const start = Date.now();
  try {
    const point = await placeWithMappls(ref, settings.apiKey ?? '', settings.timeoutMs);
    log.info({ status: 'success', latency_ms: Date.now() - start, resolved: point !== null });
    await redisStep(
      'geo.place.cacheWrite',
      (redis) => cachePlace(redis, ref, point, settings),
      undefined,
    );
    return placeResponse(point);
  } catch (err) {
    const config = err instanceof ConfigError;
    log[config ? 'error' : 'warn']({
      status: 'failure',
      error: errorMessage(err),
      error_type: errorType(err),
      latency_ms: Date.now() - start,
    });
    return send(config ? CONFIG_ERROR : UNAVAILABLE);
  }
}
