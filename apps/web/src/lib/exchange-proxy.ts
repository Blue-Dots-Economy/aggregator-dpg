/**
 * Guarded proxy for the Exchange BFF routes (`/api/console/exchange/**`).
 *
 * Checks the caller may operate exchanges, then runs `consoleMutation`
 * against `/v1/exchange/...`.
 *
 * @module apps/web/src/lib/exchange-proxy
 */

import 'server-only';
import { type NextRequest, type NextResponse } from 'next/server';
import { consoleMutation, invalidIdResponse } from './console-proxy';
import { mayOperateExchange } from './exchange-access.server';

/** Options of {@link exchangeMutation}. */
export interface ExchangeMutationOptions {
  method: 'POST' | 'PUT' | 'DELETE';
  /** Path under `/v1/exchange`, with any id already validated and encoded. */
  path: string;
}

/**
 * Runs one Exchange mutation for a caller who may operate exchanges.
 *
 * @param req - The incoming request.
 * @param opts - Method and API path.
 * @returns 404 when the caller may not operate exchanges, else the upstream response.
 */
export async function exchangeMutation(
  req: NextRequest,
  opts: ExchangeMutationOptions,
): Promise<NextResponse> {
  if (!(await mayOperateExchange())) return invalidIdResponse();
  return consoleMutation(req, {
    method: opts.method,
    path: `/v1/exchange${opts.path}`,
    service: 'exchange',
  });
}
