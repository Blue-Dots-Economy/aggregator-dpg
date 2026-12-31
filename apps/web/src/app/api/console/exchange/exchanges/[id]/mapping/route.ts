/**
 * Console BFF: the saved mapping of one pack of an exchange, as text.
 *   GET /api/console/exchange/exchanges/:id/mapping?schemaPack=<url>
 *     → API GET /v1/exchange/exchanges/:id/mapping?schemaPack=<url>
 *
 * Read only. Needs capability `exchange.operate` and the Exchange feature.
 * Sent with the caller's own token; the upstream response passes through unchanged.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { z } from 'zod';
import { invalidIdResponse } from '@/lib/console-proxy';
import { isExchangeId } from '@/lib/exchange-packs';
import { exchangeRead } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

const MappingQuery = z.object({ schemaPack: z.string().min(1) });

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!isExchangeId(id)) return invalidIdResponse();
  return exchangeRead(req, {
    path: `/exchanges/${encodeURIComponent(id)}/mapping`,
    query: MappingQuery,
  });
}
