/**
 * Console BFF: retire a verification config (network admin).
 *   POST /api/console/instance/verification/configs/retire/:id
 *     → API POST /v1/instance/verification/configs/retire/:id
 *
 * Guarded by `consoleMutation` (JSON request, same-origin) and sent with the
 * caller's own token. The `If-Match` header is passed on; the API needs it.
 * The API takes no body, so none is sent. The upstream response passes
 * through unchanged.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { consoleMutation, invalidIdResponse, isUuid } from '@/lib/console-proxy';

export const runtime = 'nodejs';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ id: string }> },
): Promise<NextResponse> {
  const { id } = await params;
  if (!isUuid(id)) return invalidIdResponse();
  return consoleMutation(req, {
    method: 'POST',
    path: `/v1/instance/verification/configs/retire/${id}`,
    service: 'console',
    forwardHeaders: ['If-Match'],
    omitBody: true,
  });
}
