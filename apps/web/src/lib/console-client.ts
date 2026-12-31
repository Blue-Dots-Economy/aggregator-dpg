/**
 * Browser-side caller of the console's BFF mutations.
 *
 * Sends same-origin JSON and returns the status and body instead of throwing,
 * so a view can show the error next to what failed.
 *
 * @module apps/web/src/lib/console-client
 */

import {
  UserSchema,
  type SelfAddRequest,
  type User,
  KnownAsValuesSchema,
  OrgKnownAsUpdateResponseSchema,
  type KnownAsValuesRequest,
  type OrgKnownAsUpdateRequest,
  type OrgKnownAsUpdateResponse,
} from '@aggregator-dpg/shared-primitives/user-org';
import { z } from 'zod';
import { readErrorEnvelope, type ErrorEnvelope } from './api-error';
import { parseResponseBody, ResponseShapeError } from './response-shape-error';

/** One field error of a problem body, located by the JSON Pointer of its field. */
export interface ProblemFieldError {
  pointer: string;
  code: string;
}

/** The API's error body, as far as the console reads it. */
export type ConsoleError = Pick<ErrorEnvelope, 'code' | 'fields'> & {
  /** The field errors of a problem body; absent when it has none. */
  errors?: ProblemFieldError[];
};

/** The parts of a problem body beside the `error` object. Malformed parts read as absent. */
const ProblemSchema = z.object({
  code: z.string().optional().catch(undefined),
  errors: z.array(z.unknown()).optional().catch(undefined),
});

const ProblemFieldErrorSchema = z.object({ pointer: z.string(), code: z.string() });

/** The well-formed field errors of a problem body. */
function readProblemErrors(entries: readonly unknown[] | undefined): ProblemFieldError[] {
  return (entries ?? []).flatMap((raw) => {
    const parsed = ProblemFieldErrorSchema.safeParse(raw);
    return parsed.success ? [parsed.data] : [];
  });
}

/** The error code a view gets when an OK body does not match its schema. */
export const RESPONSE_SHAPE_CODE = 'RESPONSE_SHAPE';

export type ConsoleSendResult<T> =
  { ok: true; status: number; data: T } | { ok: false; status: number; error: ConsoleError };

/**
 * Reads the error of a failed console response body.
 *
 * @param body - The parsed body, or `null` when it was not JSON.
 * @returns The code (of the `error` object, else of the problem body), the fields and the field errors; empty when the body has none.
 */
function readConsoleError(body: unknown): ConsoleError {
  const { code: envelopeCode, fields } = readErrorEnvelope(body);
  const problem = ProblemSchema.safeParse(body);
  const code = envelopeCode ?? (problem.success ? problem.data.code : undefined);
  const errors = readProblemErrors(problem.success ? problem.data.errors : undefined);
  return {
    ...(code !== undefined ? { code } : {}),
    ...(fields !== undefined ? { fields } : {}),
    ...(errors.length > 0 ? { errors } : {}),
  };
}

/**
 * Reads a response body as JSON.
 *
 * @returns The body, or `null` when it is not JSON.
 */
async function readJson(res: Response): Promise<unknown> {
  try {
    return await res.json();
  } catch {
    return null;
  }
}

/**
 * Checks the body of an OK console response with its schema.
 *
 * @param res - The OK response. Its body is consumed.
 * @param url - The BFF path, for the log line.
 * @param schema - The expected body.
 * @returns The parsed body, or the `RESPONSE_SHAPE` error. Logs field paths only.
 * @throws {Error} Any failure other than a `ResponseShapeError`.
 */
async function readOkBody<S extends z.ZodType>(
  res: Response,
  url: string,
  schema: S,
): Promise<ConsoleSendResult<z.output<S>>> {
  try {
    return { ok: true, status: res.status, data: await parseResponseBody(res, url, schema) };
  } catch (err) {
    if (!(err instanceof ResponseShapeError)) throw err;
    console.error('[console] unexpected response shape', { url, issues: err.issueSummary() });
    return { ok: false, status: res.status, error: { code: RESPONSE_SHAPE_CODE } };
  }
}

/**
 * Calls a console BFF route and checks the OK body with a schema.
 *
 * @param url - BFF path, e.g. `/api/console/user/metadata/<id>`.
 * @param method - `POST` or `PATCH`.
 * @param schema - The expected OK body.
 * @param body - JSON body.
 * @param headers - Extra request headers, e.g. `If-Match`.
 * @returns The outcome; an OK body that does not match gives the `RESPONSE_SHAPE` error code. Never throws.
 */
export async function sendConsole<S extends z.ZodType>(
  url: string,
  method: 'POST' | 'PATCH',
  schema: S,
  body: unknown,
  headers?: Readonly<Record<string, string>>,
): Promise<ConsoleSendResult<z.output<S>>> {
  let res: Response;
  try {
    res = await fetch(url, {
      method,
      headers: { 'Content-Type': 'application/json', ...headers },
      credentials: 'same-origin',
      body: JSON.stringify(body),
    });
  } catch {
    return { ok: false, status: 0, error: {} };
  }
  if (!res.ok)
    return { ok: false, status: res.status, error: readConsoleError(await readJson(res)) };
  return readOkBody(res, url, schema);
}

/**
 * Reads a console BFF route and checks the body with a schema.
 *
 * @param url - BFF path, e.g. `/api/console/org/parent/options/<id>`.
 * @param schema - The expected OK body.
 * @returns The outcome; an OK body that does not match gives the `RESPONSE_SHAPE` error code. Never throws.
 */
export async function getConsole<S extends z.ZodType>(
  url: string,
  schema: S,
): Promise<ConsoleSendResult<z.output<S>>> {
  let res: Response;
  try {
    res = await fetch(url, { credentials: 'same-origin' });
  } catch {
    return { ok: false, status: 0, error: {} };
  }
  if (!res.ok)
    return { ok: false, status: res.status, error: readConsoleError(await readJson(res)) };
  return readOkBody(res, url, schema);
}

/** Message keys for error codes that need no more detail. */
const CODE_KEYS: Readonly<Record<string, string>> = {
  ORG_NAME_TAKEN: 'errors.name_taken',
  ROLE_ASSIGNMENT_NOT_ALLOWED: 'errors.role_not_allowed',
  ROLE_INVALID: 'errors.role_invalid',
  ROLE_EXISTS: 'errors.role_exists',
  ROLE_BUILTIN: 'errors.role_builtin',
  ROLE_IN_USE: 'errors.role_in_use',
  ROLE_LIMIT_REACHED: 'errors.role_limit',
  ORG_DEPTH_LIMIT: 'errors.depth_limit',
  ORG_CHILD_LIMIT: 'errors.child_limit',
  ORG_TOTAL_LIMIT: 'errors.total_limit',
  ORG_PARENT_CYCLE: 'errors.parent_cycle',
  ALREADY_COORDINATOR: 'errors.already_coordinator',
  ORG_NOT_ELIGIBLE: 'errors.org_not_eligible',
  NOT_ORG_OWNER: 'errors.not_org_owner',
  OWNER_PHONE_REQUIRED: 'errors.owner_phone_required',
  INVALID_PHONE: 'errors.phone_invalid',
  PHONE_EXISTS: 'errors.phone_exists',
};

/** Message keys for error codes that name the cause in `fields`, as `[field, value, key]`. */
const FIELD_KEYS: Readonly<Record<string, ReadonlyArray<readonly [string, string, string]>>> = {
  CONFLICT: [
    ['reason', 'busy', 'errors.busy'],
    ['reason', 'not_movable', 'errors.not_movable'],
    ['reason', 'moved', 'errors.org_moved'],
    ['reason', 'contact_shared', 'errors.contact_shared'],
  ],
  SCHEMA_VALIDATION: [
    ['parent_id', 'invalid', 'errors.parent_invalid'],
    ['known_as', 'invalid', 'errors.known_as_invalid'],
    ['known_as_values', 'unknown_key', 'errors.known_as_values_changed'],
  ],
};

/** The message key for an HTTP status with no more specific message. */
function statusKey(status: number): string {
  if (status === 0) return 'errors.network';
  if (status === 401) return 'errors.signed_out';
  if (status === 403) return 'errors.forbidden';
  if (status >= 500) return 'errors.server';
  return 'errors.generic';
}
/** The reply to a `known_as_values` update: the org and the saved list, with its keys. */
const OrgKnownAsValuesUpdateResponseSchema = OrgKnownAsUpdateResponseSchema.extend({
  known_as_values: KnownAsValuesSchema,
});
export type OrgKnownAsValuesUpdateResponse = z.infer<typeof OrgKnownAsValuesUpdateResponseSchema>;

/**
 * Sets an organisation's "known as" value (owner of its parent).
 *
 * @param orgId - The organisation.
 * @param knownAs - A key from the choices of the org's parent (`knownAsChoices`).
 * @returns The outcome, with the updated org on success.
 */
export function setOrgKnownAs(
  orgId: string,
  knownAs: string,
): Promise<ConsoleSendResult<OrgKnownAsUpdateResponse>> {
  const body: OrgKnownAsUpdateRequest = { known_as: knownAs };
  return sendConsole(
    `/api/console/org/known-as/${orgId}`,
    'PATCH',
    OrgKnownAsUpdateResponseSchema,
    body,
  );
}

/**
 * Replaces the "known as" values an organisation defines for its direct
 * children (its owner, or the network admin for the root).
 *
 * @param orgId - The organisation that defines the list.
 * @param values - The full list; saved entries keep their key, new ones omit it.
 * @returns The outcome, with the updated org and the saved list (keys filled) on success.
 */
export function setOrgKnownAsValues(
  orgId: string,
  values: KnownAsValuesRequest,
): Promise<ConsoleSendResult<OrgKnownAsValuesUpdateResponse>> {
  const body: OrgKnownAsUpdateRequest = { known_as_values: values };
  return sendConsole(
    `/api/console/org/known-as/${orgId}`,
    'PATCH',
    OrgKnownAsValuesUpdateResponseSchema,
    body,
  );
}

/**
 * Returns the console message key for a failed call.
 *
 * @param r - A failed result.
 * @returns A key under `console.errors`.
 */
export function errorKey(r: { status: number; error: ConsoleError }): string {
  if (r.error.code === RESPONSE_SHAPE_CODE) return 'errors.response_shape';
  if (r.status === 429) return 'errors.rate_limited';
  if (r.status === 404) return 'errors.not_found';
  const code = r.error.code ?? '';
  const byCode = CODE_KEYS[code];
  if (byCode) return byCode;
  const fields = r.error.fields ?? {};
  const byField = FIELD_KEYS[code]?.find(([field, value]) => fields[field] === value);
  if (byField) return byField[2];
  return statusKey(r.status);
}

/**
 * Adds the signed-in owner's own coordinator account to an organisation they own.
 *
 * @param body - Organisation, profile types and the stamped consent.
 * @returns The outcome, with the new account on success.
 */
export function addMyself(body: SelfAddRequest): Promise<ConsoleSendResult<User>> {
  return sendConsole('/api/console/user/self-add', 'POST', UserSchema, body);
}

/** The reply to starting acting mode: where the owner works next. */
const ActingStartResponseSchema = z.object({ redirect: z.string() });

/** The BFF's `409` code while the owner's token does not yet carry the account's roles. */
export const ACTING_NOT_READY = 'ACTING_NOT_READY';

/**
 * Starts acting as the owner's own coordinator account (`POST /api/auth/acting`).
 *
 * @param accountId - The owner's own coordinator account, from `read/me`.
 * @returns The outcome, with the page to open on success.
 */
export function startActing(
  accountId: string,
): Promise<ConsoleSendResult<z.infer<typeof ActingStartResponseSchema>>> {
  return sendConsole('/api/auth/acting', 'POST', ActingStartResponseSchema, { accountId });
}
