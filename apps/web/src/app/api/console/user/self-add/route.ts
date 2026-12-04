/**
 * Console BFF: an org owner adds their own coordinator account to My Team.
 *   POST /api/console/user/self-add → API POST /v1/user/self/add
 *
 * Guarded by `consoleMutation` (JSON body, same-origin) and sent with the
 * caller's own token. The upstream response passes through unchanged. On
 * success the cached console actor is dropped, so the next page shows the new
 * account ("Onboard participants", the "You" tag) without waiting for the cache.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { consoleMutationRefreshingActor } from '@/lib/console-proxy';

export const runtime = 'nodejs';

export function POST(req: NextRequest): Promise<NextResponse> {
  return consoleMutationRefreshingActor(req, {
    method: 'POST',
    path: '/v1/user/self/add',
    service: 'console',
  });
}
