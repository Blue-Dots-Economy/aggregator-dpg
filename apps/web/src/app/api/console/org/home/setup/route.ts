/**
 * Console BFF: the network admin sets up its own team org.
 *   POST /api/console/org/home/setup → API POST /v1/org/home/setup
 *
 * Guarded by `consoleMutation` (JSON body, same-origin) and sent with the
 * caller's own token. The upstream response passes through unchanged. On
 * success the cached console actor is dropped, so the next page shows the new
 * org and the network admin's coordinator account.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { consoleMutationRefreshingActor } from '@/lib/console-proxy';

export const runtime = 'nodejs';

export function POST(req: NextRequest): Promise<NextResponse> {
  return consoleMutationRefreshingActor(req, {
    method: 'POST',
    path: '/v1/org/home/setup',
    service: 'console',
  });
}
