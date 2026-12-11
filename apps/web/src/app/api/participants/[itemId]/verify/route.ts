/**
 * BFF proxy: verify a participant's profile.
 *   POST /api/participants/:itemId/verify → API POST /v1/participants/:itemId/verify
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { callApi } from '@/lib/upstream-client';
import { passthrough, proxyFailureResponse, readJsonBody } from '@/lib/bff-proxy';
import { invalidIdResponse, isItemId } from '@/lib/bff-input';

export const runtime = 'nodejs';

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
): Promise<NextResponse> {
  const { itemId } = await params;
  if (!isItemId(itemId)) return invalidIdResponse();
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  try {
    const upstream = await callApi(`/v1/participants/${encodeURIComponent(itemId)}/verify`, {
      method: 'POST',
      body: parsed.body,
    });
    return await passthrough(upstream);
  } catch (err) {
    return proxyFailureResponse(err, 'participant-verification');
  }
}
