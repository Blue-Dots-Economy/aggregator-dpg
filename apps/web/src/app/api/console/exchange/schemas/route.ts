/**
 * Console BFF: one of this exchange's schema packs, as a field list.
 *   GET /api/console/exchange/schemas?pack=<url> → API GET /v1/exchange/schemas?pack=<url>
 *
 * Read only. Needs capability `exchange.operate` and the Exchange feature.
 * Sent with the caller's own token; the upstream response passes through unchanged.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { z } from 'zod';
import { exchangeRead } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

const SchemaQuery = z.object({ pack: z.string().min(1) });

export async function GET(req: NextRequest): Promise<NextResponse> {
  return exchangeRead(req, { path: '/schemas', query: SchemaQuery });
}
