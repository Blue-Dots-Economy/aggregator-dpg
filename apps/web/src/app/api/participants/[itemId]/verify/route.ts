/**
 * BFF proxy: verify a participant's profile.
 *   POST /api/participants/:itemId/verify → API POST /v1/participants/:itemId/verify
 *
 * The browser sends the screen's `review_version` in the body; the API takes it
 * as the If-Match header (a strong ETag). An Idempotency-Key header is passed on.
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { z } from 'zod';
import { callApi, type UpstreamCallOptions } from '@/lib/upstream-client';
import { passthrough, proxyFailureResponse, readJsonBody } from '@/lib/bff-proxy';
import { invalidIdResponse, isItemId } from '@/lib/bff-input';

export const runtime = 'nodejs';

/** A `review_version` field of the body, which becomes the If-Match header. */
const ReviewVersionBodySchema = z.object({ review_version: z.string().min(1).max(128) }).loose();

/** The browser's Idempotency-Key, as the API accepts it. */
const IdempotencyKeySchema = z.string().min(1).max(255);

/** Moves a `review_version` from the body to If-Match and passes on a valid Idempotency-Key. */
function upstreamCall(body: unknown, idempotencyKey: string | null): UpstreamCallOptions {
  const key = IdempotencyKeySchema.safeParse(idempotencyKey);
  const keyHeader: Record<string, string> = key.success ? { 'Idempotency-Key': key.data } : {};
  const parsed = ReviewVersionBodySchema.safeParse(body);
  if (!parsed.success) return { method: 'POST', headers: keyHeader, body };
  const { review_version: version, ...rest } = parsed.data;
  return { method: 'POST', headers: { ...keyHeader, 'If-Match': `"${version}"` }, body: rest };
}

export async function POST(
  req: NextRequest,
  { params }: { params: Promise<{ itemId: string }> },
): Promise<NextResponse> {
  const { itemId } = await params;
  if (!isItemId(itemId)) return invalidIdResponse();
  const parsed = await readJsonBody(req);
  if (!parsed.ok) return parsed.response;
  try {
    const upstream = await callApi(
      `/v1/participants/${encodeURIComponent(itemId)}/verify`,
      upstreamCall(parsed.body, req.headers.get('idempotency-key')),
    );
    return await passthrough(upstream);
  } catch (err) {
    return proxyFailureResponse(err, 'participant-verification');
  }
}
