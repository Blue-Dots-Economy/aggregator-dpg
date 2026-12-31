/**
 * Console BFF: register (the first time) and publish this exchange.
 *   POST /api/console/exchange/self/publish → API POST /v1/exchange/self/publish
 *
 * Needs capability `exchange.operate` and the Exchange feature. Guarded by
 * `consoleMutation` (JSON body, same-origin) and sent with the caller's own token.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { exchangeMutation } from '@/lib/exchange-proxy';

export const runtime = 'nodejs';

export async function POST(req: NextRequest): Promise<NextResponse> {
  return exchangeMutation(req, { method: 'POST', path: '/self/publish' });
}
