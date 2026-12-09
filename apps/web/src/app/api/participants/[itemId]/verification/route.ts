/**
 * BFF proxy: a participant's verification screen.
 *   GET /api/participants/:itemId/verification → API GET /v1/participants/:itemId/verification
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { callApi } from '@/lib/upstream-client';
import { passthrough, proxyFailureResponse } from '@/lib/bff-proxy';
import { invalidIdResponse, isItemId } from '@/lib/bff-input';

export const runtime = 'nodejs';

export async function GET(
  _req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
): Promise<NextResponse> {
  const { itemId } = await params;
  if (!isItemId(itemId)) return invalidIdResponse();
  try {
    const upstream = await callApi(`/v1/participants/${encodeURIComponent(itemId)}/verification`, {
      method: 'GET',
    });
    return await passthrough(upstream);
  } catch (err) {
    return proxyFailureResponse(err, 'participant-verification');
  }
}
