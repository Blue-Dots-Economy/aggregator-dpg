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
import { callApi } from './upstream-client';
import { passthrough, proxyFailureResponse } from './bff-proxy';
import { parseQuery, type QuerySchema } from './bff-input';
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

/** Options of {@link exchangeRead}. */
export interface ExchangeReadOptions {
  /** Path under `/v1/exchange`, with any id already validated and encoded. */
  path: string;
  /** The query the route takes; only its keys are forwarded. */
  query: QuerySchema;
}

/**
 * Runs one Exchange read for a caller who may operate exchanges.
 *
 * @param req - The incoming request.
 * @param opts - API path and query schema.
 * @returns 404 when the caller may not operate exchanges, 400 for a bad query, else the upstream response.
 */
export async function exchangeRead(
  req: NextRequest,
  opts: ExchangeReadOptions,
): Promise<NextResponse> {
  if (!(await mayOperateExchange())) return invalidIdResponse();
  const query = parseQuery(req.nextUrl.searchParams, opts.query);
  if (!query.ok) return query.response;
  try {
    const upstream = await callApi(`/v1/exchange${opts.path}${query.search}`, { method: 'GET' });
    return await passthrough(upstream);
  } catch (err) {
    return proxyFailureResponse(err, 'exchange');
  }
}
