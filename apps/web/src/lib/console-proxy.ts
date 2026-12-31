/**
 * Shared helpers for the console's mutating BFF routes.
 *
 * Each mutation refuses cross-site or non-JSON requests ({@link rejectCrossSite}),
 * validates the path id, and forwards the JSON body with the caller's own token
 * via `callApi`. Never use the service token here. The upstream response is
 * passed through unchanged.
 *
 * @module apps/web/src/lib/console-proxy
 */

import { type NextRequest, type NextResponse } from 'next/server';
import { callApi } from './upstream-client';
import { passthrough, proxyFailureResponse, readJsonBody } from './bff-proxy';
import { rejectCrossSite } from './same-origin';
import { SESSION_COOKIE } from './cookies';
import { getSessionStore } from './session';

export { invalidIdResponse } from './bff-input';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a path segment is a UUID (the only id shape the console APIs take).
 *
 * @param id - The raw segment.
 * @returns True for a UUID.
 */
export function isUuid(id: string): boolean {
  return UUID_RE.test(id);
}

const ROLE_KEY_RE = /^[a-z][a-z0-9_]{0,39}$/;

/**
 * Whether a path segment is a role key (lower-case letters, digits, underscores).
 *
 * @param key - The raw segment.
 * @returns True for a role key.
 */
export function isRoleKey(key: string): boolean {
  return ROLE_KEY_RE.test(key);
}

/** Options of {@link consoleMutation}. */
export interface ConsoleMutationOptions {
  method: 'POST' | 'PATCH';
  /** Upstream path, already carrying a validated id. */
  path: string;
  /** Service label for the 503 code. */
  service: string;
  /** Request headers passed on to the API when present, e.g. `If-Match`. No other header is passed on. */
  forwardHeaders?: readonly string[];
  /** Sends no body to the API. The request must still be JSON, for the cross-site check. */
  omitBody?: boolean;
}

/** The named headers the request carries, under the names given. */
function pickHeaders(req: NextRequest, names: readonly string[]): Record<string, string> {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = req.headers.get(name);
      return value === null ? [] : [[name, value]];
    }),
  );
}

/**
 * Runs one guarded console mutation.
 *
 * @param req - The incoming request.
 * @param opts - Method, upstream path, service label, headers to pass on.
 * @returns The upstream response, or the guard's / proxy's error response.
 */
export async function consoleMutation(
  req: NextRequest,
  opts: ConsoleMutationOptions,
): Promise<NextResponse> {
  const refused = rejectCrossSite(req);
  if (refused) return refused;
  const body = await readJsonBody(req);
  if (!body.ok) return body.response;
  try {
    const headers = pickHeaders(req, opts.forwardHeaders ?? []);
    const upstream = await callApi(opts.path, {
      method: opts.method,
      ...(opts.omitBody ? {} : { body: body.body }),
      ...(Object.keys(headers).length > 0 ? { headers } : {}),
    });
    return await passthrough(upstream);
  } catch (err) {
    return proxyFailureResponse(err, opts.service);
  }
}

/**
 * {@link consoleMutation} for a change to the caller's own accounts (an owner
 * adding itself to its team, the network admin setting up its team). On
 * success the cached console actor is dropped, so the next page shows the new
 * accounts without waiting for the cache. A 409 drops it too: the accounts
 * changed elsewhere (a team set up in another tab), so the cache is stale.
 *
 * @param req - The incoming request.
 * @param opts - Method, upstream path, service label.
 * @returns The upstream response, unchanged.
 */
export async function consoleMutationRefreshingActor(
  req: NextRequest,
  opts: ConsoleMutationOptions,
): Promise<NextResponse> {
  const res = await consoleMutation(req, opts);
  const sid = req.cookies.get(SESSION_COOKIE)?.value;
  const stale = res.ok || res.status === 409;
  if (stale && sid) await getSessionStore().update(sid, { consoleActor: undefined });
  return res;
}
