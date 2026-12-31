/**
 * Console BFF: resume a suspended exchange.
 *   POST /api/console/exchange/exchanges/:id/resume → API POST /v1/exchange/exchanges/:id/resume
 *
 * Needs capability `exchange.operate` and the Exchange feature. Guarded by
 * `consoleMutation` (JSON body, same-origin) and sent with the caller's own token.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { invalidIdResponse } from '@/lib/console-proxy';
import { isExchangeId } from '@/lib/exchange-packs';
import { exchangeMutation } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!isExchangeId(id)) return invalidIdResponse();
  return exchangeMutation(req, {
    method: 'POST',
    path: `/exchanges/${encodeURIComponent(id)}/resume`,
  });
}
