/**
 * Console BFF: change the mappings of our pending outgoing request.
 *   PUT /api/console/exchange/requests/:requestId/mappings → API PUT /v1/exchange/requests/:requestId/mappings
 *
 * Needs capability `exchange.operate` and the Exchange feature. Guarded by
 * `consoleMutation` (JSON body, same-origin) and sent with the caller's own token.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { invalidIdResponse } from '@/lib/console-proxy';
import { isRequestId } from '@/lib/exchange-packs';
import { exchangeMutation } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

export async function PUT(
  req: NextRequest,
  { params }: { params: Promise<{ requestId: string }> },
): Promise<NextResponse> {
  const { requestId } = await params;
  if (!isRequestId(requestId)) return invalidIdResponse();
  return exchangeMutation(req, { method: 'PUT', path: `/requests/${requestId}/mappings` });
}
