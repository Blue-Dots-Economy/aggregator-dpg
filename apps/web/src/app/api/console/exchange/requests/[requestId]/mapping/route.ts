/**
 * Console BFF: the saved mapping of one pack on our request, as text.
 *   GET /api/console/exchange/requests/:requestId/mapping?schemaPack=<url>
 *     → API GET /v1/exchange/requests/:requestId/mapping?schemaPack=<url>
 *
 * Read only. Needs capability `exchange.operate` and the Exchange feature.
 * Sent with the caller's own token; the upstream response passes through unchanged.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { z } from 'zod';
import { invalidIdResponse } from '@/lib/console-proxy';
import { isRequestId } from '@/lib/exchange-packs';
import { exchangeRead } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

const MappingQuery = z.object({ schemaPack: z.string().min(1) });

export async function GET(
  req: NextRequest,
  { params }: { params: Promise<{ requestId: string }> },
): Promise<NextResponse> {
  const { requestId } = await params;
  if (!isRequestId(requestId)) return invalidIdResponse();
  return exchangeRead(req, {
    path: `/requests/${requestId}/mapping`,
    query: MappingQuery,
  });
}
