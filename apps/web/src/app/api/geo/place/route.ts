/**
 * Mappls point lookup for a picked address suggestion, for same-site callers (signed in or not).
 *
 *   GET /api/geo/place?ref=
 *
 * See `lib/geo/geo-search.server.ts`.
 */
import { type NextRequest, type NextResponse } from 'next/server';
import { geoPlaceResponse } from '@/lib/geo/geo-search.server';

export const runtime = 'nodejs';

/** Returns `{ lat, lng }` for the suggestion's eLoc. */
export function GET(req: NextRequest): Promise<NextResponse> {
  return geoPlaceResponse(req);
}
