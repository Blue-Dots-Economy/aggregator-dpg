/**
 * Handler behind `GET /api/geo/place`: the point of a picked Mappls
 * suggestion, for the anonymous address widgets. Part of `apps/web`;
 * server-only.
 *
 * Mirrors the Signals API's `/v1/geo/place` contract.
 *
 * @module apps/web/lib/geo/geo-search.server
 */
import { NextResponse, type NextRequest } from 'next/server';
import { ConfigError, errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';
import { invalidQueryResponse } from '../bff-input';
import { clientIp } from '../client-ip';
import { logger, pickRequestId } from '../logger';
import { getRedisClient } from '../session/redis-client';
import { admitGeoCall } from './geo-budget.server';
import { getGeoSearchSettings, type GeoSearchSettings } from './geo-search-settings';
import { placeWithMappls } from './mappls.server';

const ELOC_RE = /^[A-Za-z0-9]{6,10}$/;

/** A refusal sent as `{ error, message }`. */
interface Fail {
  status: 404 | 429 | 503;
  error: string;
  message: string;
}

const NOT_AVAILABLE: Fail = {
  status: 404,
  error: 'GEO_SEARCH_NOT_AVAILABLE',
  message: 'Place lookup through this app is not used by this deployment',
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

/** Checks the deployment uses Mappls and is configured for it; logs a misconfiguration. */
function readiness(settings: GeoSearchSettings): Fail | null {
  if (!settings.mappls) return NOT_AVAILABLE;
  if (settings.configProblem || !settings.apiKey) {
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

/** Counts the call against the caller's limit and the daily cap. */
async function admit(req: NextRequest, settings: GeoSearchSettings): Promise<Fail | null> {
  const verdict = await admitGeoCall(getRedisClient(), clientIp(req.headers), settings);
  if (verdict === 'rate_limited') {
    return {
      status: 429,
      error: 'RATE_LIMITED',
      message: 'Too many place lookups; try again shortly',
    };
  }
  return verdict === 'cap_reached' ? UNAVAILABLE : null;
}

/**
 * `GET /api/geo/place?ref=`: the point `{ lat, lng }` of a suggestion's eLoc.
 *
 * @param req - The request.
 * @returns 200, 400 for a bad ref, or a `{ error, message }` refusal.
 */
export async function geoPlaceResponse(req: NextRequest): Promise<NextResponse> {
  const settings = getGeoSearchSettings();
  const notReady = readiness(settings);
  if (notReady) return send(notReady);
  const ref = req.nextUrl.searchParams.get('ref') ?? '';
  if (!ELOC_RE.test(ref)) return invalidQueryResponse();
  const refused = await admit(req, settings);
  if (refused) return send(refused);
  const start = Date.now();
  const log = logger.child({ reqId: pickRequestId(req.headers), operation: 'geo.place' });
  try {
    const point = await placeWithMappls(ref, settings.apiKey ?? '', settings.timeoutMs);
    log.info({ status: 'success', latency_ms: Date.now() - start, resolved: point !== null });
    if (!point) {
      return send({
        status: 404,
        error: 'LOCATION_NOT_RESOLVED',
        message: 'No place with this id',
      });
    }
    return ok(point);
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
