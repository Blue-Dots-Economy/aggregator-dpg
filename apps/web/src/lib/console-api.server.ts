/**
 * Server-side reads for the console pages.
 *
 * Reads use the user's own token (`callApi`). A search is a `POST` upstream
 * but counts as a read here. Failures navigate: no session goes to login, a
 * lost entitlement signs out with a reason, out of reach is a 404.
 *
 * @module apps/web/src/lib/console-api.server
 */

import 'server-only';
import { notFound, redirect } from 'next/navigation';
import type { z } from 'zod';
import { readApiError } from './api-error';
import { logger } from './logger';
import { parseResponseBody, ResponseShapeError } from './response-shape-error';
import { callApi } from './upstream-client';

/**
 * Reads one console API resource, or navigates away.
 *
 * @param path - Upstream path, e.g. `/v1/org/read/<id>`.
 * @param schema - The expected response body.
 * @param body - When set, the read is a `POST` with this JSON body (search).
 * @returns The schema's output.
 * @throws Navigation (redirect / notFound) on failure, as Next.js does.
 * @throws {ResponseShapeError} When an OK body does not match `schema`.
 */
export async function consoleRead<S extends z.ZodType>(
  path: string,
  schema: S,
  body?: unknown,
): Promise<z.output<S>> {
  let res: Response;
  try {
    res = await callApi(path, body === undefined ? { method: 'GET' } : { method: 'POST', body });
  } catch {
    redirect('/api/auth/login?returnTo=/console');
  }
  if (res.status === 401) redirect('/api/auth/login?returnTo=/console');
  if (res.status === 404) notFound();
  if (res.status === 403) {
    const code = (await readApiError(res))?.code;
    if (code === 'USER_NOT_PROVISIONED')
      redirect('/api/auth/logout?reason=console_not_provisioned');
    if (code === 'NOT_ORG_ADMIN') redirect('/api/auth/logout?reason=console_no_org');
    // Route not available to this actor: back to the console home.
    redirect('/console');
  }
  if (!res.ok) throw new Error(`console read failed (${res.status})`);
  try {
    return await parseResponseBody(res, path, schema);
  } catch (err) {
    if (err instanceof ResponseShapeError) {
      logger.error({
        operation: 'consoleRead',
        status: 'failure',
        path,
        error: err.message,
        issues: err.issueSummary(),
      });
    }
    throw err;
  }
}

/** How a read that does not navigate ended. */
export type ConsoleReadOutcome<T> =
  { kind: 'ok'; data: T } | { kind: 'not_found' } | { kind: 'failed' };

/** Reads a resource without navigating. Logs a failure under `operation`. */
async function readOutcome<S extends z.ZodType>(
  path: string,
  schema: S,
  operation: string,
): Promise<ConsoleReadOutcome<z.output<S>>> {
  try {
    const res = await callApi(path, { method: 'GET' });
    if (!res.ok) {
      logger.info({ operation, status: 'skipped', path, http_status: res.status });
      return res.status === 404 ? { kind: 'not_found' } : { kind: 'failed' };
    }
    return { kind: 'ok', data: await parseResponseBody(res, path, schema) };
  } catch (err) {
    if (err instanceof ResponseShapeError) {
      logger.warn({
        operation,
        status: 'failure',
        path,
        error: err.message,
        issues: err.issueSummary(),
      });
    }
    return { kind: 'failed' };
  }
}

/**
 * Reads an optional console resource, returning null on any failure.
 *
 * For panels that are hidden when unavailable, e.g. RBAC grants when access
 * control is off (503) or the caller lacks the capability (403).
 *
 * @param path - Upstream path.
 * @param schema - The expected response body.
 * @returns The schema's output, or null.
 */
export async function consoleReadOptional<S extends z.ZodType>(
  path: string,
  schema: S,
): Promise<z.output<S> | null> {
  const outcome = await readOutcome(path, schema, 'consoleReadOptional');
  return outcome.kind === 'ok' ? outcome.data : null;
}

/**
 * Reads a console resource and says how the read ended, without navigating.
 *
 * For a page that answers "not found" for a missing resource and shows a
 * notice when the read failed for another reason.
 *
 * @param path - Upstream path.
 * @param schema - The expected response body.
 * @returns The schema's output, `not_found` for a 404, or `failed` for any other failure.
 */
export async function consoleReadOutcome<S extends z.ZodType>(
  path: string,
  schema: S,
): Promise<ConsoleReadOutcome<z.output<S>>> {
  return readOutcome(path, schema, 'consoleReadOutcome');
}
