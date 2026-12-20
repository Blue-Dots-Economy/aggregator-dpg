/**
 * OpenAPI helpers for the api app's error responses (RFC 9457 problem details
 * plus the legacy envelope). Routes spread `errorResponses(...)` into
 * `schema.response` to document their error statuses.
 */

import { z } from 'zod';
import type { ErrorEnvelope, ProblemBody } from './serialize.js';

/** Content type of every error response (RFC 9457). */
export const PROBLEM_CONTENT_TYPE = 'application/problem+json';

/**
 * Zod mirror of {@link import('./serialize.js').ErrorEnvelope}. Passthrough
 * on every object so the serializer can never strip envelope fields.
 */
export const ErrorEnvelopeSchema = z
  .object({
    error: z
      .object({
        code: z.string(),
        title: z.string(),
        detail: z.string(),
        docs: z.string().optional(),
        fields: z.record(z.string(), z.unknown()).optional(),
        requestId: z.string(),
        timestamp: z.string(),
      })
      .loose()
      .meta({
        deprecated: true,
        description: 'Legacy error envelope; use the RFC 9457 fields instead.',
      }),
  })
  .loose();

/** Zod mirror of {@link import('./serialize.js').ProblemBody}, published as the error schema. */
export const ProblemSchema = ErrorEnvelopeSchema.extend({
  type: z.string(),
  title: z.string(),
  status: z.number().int(),
  detail: z.string(),
  code: z.string(),
  request_id: z.string(),
  errors: z
    .array(z.object({ pointer: z.string(), code: z.string(), detail: z.string() }))
    .optional(),
}).loose();

/**
 * Fails to typecheck if the schema stops matching {@link ErrorEnvelope}.
 *
 * Property types are widened with `| undefined` because zod infers optionals that way.
 */
type _Expect<T extends true> = T;
type _WidenOptional<T> = { [K in keyof T]: T[K] | undefined };
type _ErrorEnvelopeSchemaMatchesType = _Expect<
  z.infer<typeof ErrorEnvelopeSchema> extends { error: _WidenOptional<ErrorEnvelope['error']> }
    ? true
    : false
>;
type _ProblemSchemaMatchesType = _Expect<
  z.infer<typeof ProblemSchema> extends _WidenOptional<Omit<ProblemBody, 'error'>> ? true : false
>;

/** One documented error response: the problem schema under its own content type. */
const problemResponse = { content: { [PROBLEM_CONTENT_TYPE]: { schema: ProblemSchema } } };

/**
 * Builds a `{ <status>: <problem response> }` map for the given HTTP
 * statuses, deduplicating repeats, for spreading into a route's
 * `schema.response`.
 *
 * @param statuses - HTTP status codes the route can return as errors.
 * @returns Map of status code to the problem response.
 */
export function errorResponses(...statuses: number[]): Record<number, typeof problemResponse> {
  const map: Record<number, typeof problemResponse> = {};
  for (const status of statuses) {
    map[status] = problemResponse;
  }
  return map;
}
