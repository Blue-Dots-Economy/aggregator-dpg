/**
 * Turns api errors into the response envelope and the structured log payload.
 */

import { z } from 'zod';
import { ERR } from './codes.js';
import { HttpError } from './http-error.js';

export interface ErrorEnvelope {
  error: {
    code: string;
    title: string;
    detail: string;
    docs?: string;
    fields?: Record<string, unknown>;
    requestId: string;
    timestamp: string;
  };
}

export interface ErrorLogPayload {
  code: string;
  status: number;
  title: string;
  hint: string;
  cause?: string;
  stack?: string;
  fields?: Record<string, unknown>;
}

/**
 * Builds the response body sent to the client.
 *
 * Never includes `hint` or `stack`; those are log-only.
 */
export function toEnvelope(err: HttpError, requestId: string): ErrorEnvelope {
  const body: ErrorEnvelope['error'] = {
    code: err.code,
    title: err.title,
    detail: err.detail,
    requestId,
    timestamp: new Date().toISOString(),
  };
  if (err.docs !== undefined) body.docs = err.docs;
  if (err.fields !== undefined) body.fields = err.fields;
  return { error: body };
}

/** Base of the RFC 9457 `type` URI; the shared API standard makes it the docs URL of the code. */
const PROBLEM_TYPE_BASE = 'https://docs.bluedotseconomy.org/errors/';

/** One field error in a problem body, located by a JSON Pointer (RFC 6901). */
export interface ProblemFieldError {
  pointer: string;
  code: string;
  detail: string;
}

/**
 * RFC 9457 problem details with the legacy `error` envelope kept beside them,
 * so clients that read `error.*` keep working until it is deprecated.
 */
export interface ProblemBody extends ErrorEnvelope {
  type: string;
  title: string;
  status: number;
  detail: string;
  code: string;
  request_id: string;
  errors?: ProblemFieldError[];
}

/** Fastify request-validation issues, as the error handler stores them in `fields.issues`. */
const ValidationIssuesSchema = z.array(
  z.object({ instancePath: z.string(), keyword: z.string(), message: z.string().optional() }),
);

/** Per-field messages (field name to message), as schema-driven forms report them. */
const FieldErrorsSchema = z.record(z.string(), z.string());

/** Escapes one JSON Pointer reference token (RFC 6901 section 3). */
function pointerToken(name: string): string {
  return name.replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Reads field errors from the error's `fields`, when they have one of the known shapes. */
function fieldErrors(fields: Record<string, unknown> | undefined): ProblemFieldError[] | undefined {
  const issues = ValidationIssuesSchema.safeParse(fields?.issues);
  if (issues.success) {
    return issues.data.map((i) => ({
      pointer: i.instancePath,
      code: i.keyword,
      detail: i.message ?? i.keyword,
    }));
  }
  const byField = FieldErrorsSchema.safeParse(fields?.field_errors);
  if (byField.success) {
    return Object.entries(byField.data).map(([name, detail]) => ({
      pointer: `/${pointerToken(name)}`,
      code: 'invalid',
      detail,
    }));
  }
  return undefined;
}

/**
 * Builds the wire body for an error: RFC 9457 fields plus the legacy envelope.
 *
 * @param requestId - The request id, also sent as the `x-request-id` header.
 */
export function toProblem(err: HttpError, requestId: string): ProblemBody {
  const code = err.code.toLowerCase();
  const body: ProblemBody = {
    type: `${PROBLEM_TYPE_BASE}${code}`,
    title: err.title,
    status: err.status,
    detail: err.detail,
    code,
    request_id: requestId,
    ...toEnvelope(err, requestId),
  };
  const errors = fieldErrors(err.fields);
  if (errors !== undefined && errors.length > 0) body.errors = errors;
  return body;
}

/**
 * Builds the structured log fields. Always includes `hint`. Includes `stack`
 * outside production. `cause` flattened to a string.
 */
export function toLogPayload(err: HttpError, includeStack: boolean): ErrorLogPayload {
  const payload: ErrorLogPayload = {
    code: err.code,
    status: err.status,
    title: err.title,
    hint: err.hint,
  };
  if (err.cause !== undefined) payload.cause = String(err.cause);
  if (includeStack && err.stack !== undefined) payload.stack = err.stack;
  if (err.fields !== undefined) payload.fields = err.fields;
  return payload;
}

/**
 * Converts any thrown value into an HttpError. Unknown errors become
 * ERR.INTERNAL with the original as `cause`.
 */
export function coerceToHttpError(value: unknown): HttpError {
  if (value instanceof HttpError) return value;
  if (value instanceof Error) {
    return new HttpError(ERR.INTERNAL, { cause: value });
  }
  return new HttpError(ERR.INTERNAL, { cause: value });
}
