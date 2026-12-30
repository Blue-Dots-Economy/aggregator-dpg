/**
 * Console BFF: create a verification config (network admin).
 *   POST /api/console/instance/verification/configs/create
 *     → API POST /v1/instance/verification/configs/create
 *
 * Guarded by `consoleMutation` (JSON body, same-origin) and sent with the
 * caller's own token. The `Idempotency-Key` header is passed on. The upstream
 * response passes through unchanged.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { consoleMutation } from '@/lib/console-proxy';

export const runtime = 'nodejs';

export async function POST(req: NextRequest): Promise<NextResponse> {
  return consoleMutation(req, {
    method: 'POST',
    path: '/v1/instance/verification/configs/create',
    service: 'console',
    forwardHeaders: ['Idempotency-Key'],
  });
}
