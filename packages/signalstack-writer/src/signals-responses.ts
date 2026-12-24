/**
 * Zod schemas for the Signals responses that the HTTP writer reads, in the
 * signalstack-writer package. Internal to the package; not a subpath export.
 *
 * Signals serialises each of these replies through its own response schema
 * (`packages/schemas` in signals-dpg). The schemas here require what the
 * writer reads or what the matching interface type promises, and nothing
 * more, so a field Signals adds later does not fail the parse. Objects the
 * api forwards unchanged use `passthrough()` so no field is dropped.
 */

import { z } from 'zod';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

/** One profile an account holds, as `POST /accounts` and `/accounts/search` list it. */
const HeldItemSchema = z
  .object({
    item_id: z.string().min(1),
    item_network: z.string(),
    item_domain: z.string(),
    item_type: z.string(),
    lifecycle_status: z.string(),
  })
  .loose();

/** An account as `POST /api/v1/accounts` and `POST /api/v1/accounts/search` return it. */
export const AccountSummarySchema = z
  .object({
    account_id: z.string().min(1),
    held_items: z.array(HeldItemSchema),
  })
  .loose();

/** Response from `POST /api/v1/accounts/search`: at most one account. */
export const AccountSearchResponseSchema = z.object({
  data: z.array(AccountSummarySchema),
});

/** A profile as `POST /api/v1/items` and `PATCH /api/v1/items/{id}` return it. Other fields are ignored. */
export const WrittenItemSchema = z
  .object({
    item_id: z.string().min(1),
    lifecycle_status: z.string().nullish(),
    updated_at: z.string().nullish(),
  })
  .loose();

/** One per-input entry of a problem+json body (`errors[]`). */
export const ProblemErrorSchema = z
  .object({
    code: z.string(),
    pointer: z.string().optional(),
    detail: z.string().optional(),
    item_id: z.string().optional(),
  })
  .loose();

/** The parts of a problem+json (or older JSON) error body the writer reads. */
export const ProblemBodySchema = z
  .object({
    code: z.string().optional(),
    error: z.unknown().optional(),
    errors: z.array(z.unknown()).optional(),
  })
  .loose();

/**
 * Response from `POST /api/v1/admin/aggregator/upsert`. Signals returns
 * `{ org_id, created }`; only `org_id` is read.
 */
export const UpsertAggregatorResponseSchema = z.object({
  org_id: z.string().min(1),
});

/** A map of bucket name to count. Signals omits no bucket, but callers treat a missing one as 0. */
const CountMapSchema = z.record(z.string(), z.number());

const DashboardRollupSchema = z
  .object({
    total_items: z.number(),
    complete_profiles: z.number(),
    has_applications: z.number(),
    by_status: CountMapSchema,
    by_initiated_action_status: CountMapSchema,
    by_received_action_status: CountMapSchema,
    total_users: z.number(),
    avg_items_per_user: z.number(),
    avg_actions_per_user: z.number(),
    mode_wise_counts: CountMapSchema,
  })
  .loose();

const DashboardDomainSliceSchema = z
  .object({
    rollup: DashboardRollupSchema,
    items: z.array(z.record(z.string(), z.unknown())),
    total_matching: z.number(),
    next_cursor: z.string().nullable(),
  })
  .loose();

/** Response from `GET /api/v1/aggregator/dashboard`. */
export const DashboardResponseSchema = z
  .object({
    by_domain: z.record(z.string(), DashboardDomainSliceSchema),
    metadata: z
      .object({
        last_computed_at: z.string().nullable(),
        ttl_seconds: z.number(),
        refreshed: z.boolean(),
      })
      .loose(),
  })
  .loose();

const ContactValueSchema = z.object({
  value: z.string().nullable(),
  source: z.enum(['item', 'user']).nullable(),
});

const AttributeHashSchema = z.object({ hash: z.string().min(1), required: z.boolean() });

/** The full verification block, sent with `include=verification` and `reveal=private_state`. */
export const ProfileVerificationSchema = z.object({
  status: z.enum(['pending', 'verified', 'not_applicable']),
  required: z.array(z.string()).default([]),
  optional: z.array(z.string()).default([]),
  missing_required: z.array(z.string()).default([]),
  changed_fields: z.array(z.string()).default([]),
  fields_to_check_again: z.array(z.string()).default([]),
  verified_by: z.string().nullable(),
  verified_at: z.string().nullable(),
  to_sign: z
    .object({ attributes: z.record(z.string(), AttributeHashSchema) })
    .nullable()
    .default(null),
  fields: z.record(
    z.string(),
    z.object({
      state: z.enum(['verified', 'check_again', 'not_checked', 'not_added']),
      required: z.boolean(),
    }),
  ),
  current: z.record(z.string(), AttributeHashSchema),
  needs_review: z.boolean(),
});

/**
 * One profile from `GET /api/v1/items`. The verification lists are present
 * only with `reveal=private_state`, so each defaults to empty.
 */
const ItemReadRowSchema = z
  .object({
    item_id: z.string(),
    item_network: z.string(),
    item_domain: z.string(),
    item_type: z.string(),
    item_state: z.record(z.string(), z.unknown()).nullish(),
    contact: z
      .object({
        name: ContactValueSchema.optional(),
        email: ContactValueSchema.optional(),
        phone: ContactValueSchema.optional(),
      })
      .optional(),
    verification: z
      .object({
        status: z.enum(['pending', 'verified', 'not_applicable']),
        verified_at: z.string().nullable(),
      })
      .loose()
      .optional(),
    verification_status: z.enum(['pending', 'verified']),
    verified_fields: z.array(z.string()),
    reveal_failed: z.literal(true).optional(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .loose();

/** One profile from `GET /api/v1/items`, after parsing. */
export type ItemReadRow = z.output<typeof ItemReadRowSchema>;

/** Response from `GET /api/v1/items`. */
export const ItemListResponseSchema = z.object({
  data: z.array(ItemReadRowSchema),
  next_cursor: z.string().nullish(),
});

/** Response from `PUT /api/v1/items/{item_id}/verification`. */
export const AttachVerificationResponseSchema = z.object({
  record_id: z.string().min(1),
  item_id: z.string().min(1),
  status: z.enum(['pending', 'verified']),
  verified_at: z.string(),
  verified_by: z.string(),
  superseded_record_id: z.string().nullable(),
  signed: z.boolean(),
  verified_fields: z.array(z.string()),
  version: z.number().int(),
});

/**
 * Problem body of the verification call; with `DETAILS_CHANGED`, `errors[]`
 * names each changed field as `{ code: 'field_changed', pointer: '/item_state/<field>' }`.
 */
export const AttachVerificationErrorSchema = z.object({
  error: z.string().regex(/^[A-Z][A-Z0-9_]*$/),
  errors: z.array(z.object({ code: z.string(), pointer: z.string().optional() })).optional(),
});

/** One mismatch between a response and its schema: where it is and what kind. */
export interface ResponseIssue {
  /** Dot-separated field path, e.g. `items.0.item_id`. Empty for the root. */
  path: string;
  /** Zod issue code, e.g. `invalid_type`. */
  code: string;
}

/** Upper bound on the issues kept for one bad response, so one malformed list does not make a huge error. */
const MAX_REPORTED_ISSUES = 10;

/**
 * Reduces a Zod error to field paths and issue codes.
 *
 * Zod issue messages can quote the received value, and these responses hold
 * participant data, so the messages are dropped. Never add values here.
 *
 * @param pathPrefix - Path of the parsed value inside the response, e.g. `items.1`.
 * @returns At most {@link MAX_REPORTED_ISSUES} issues.
 */
export function responseIssues(error: z.ZodError, pathPrefix: string = ''): ResponseIssue[] {
  return error.issues.slice(0, MAX_REPORTED_ISSUES).map((issue) => ({
    path: (pathPrefix ? [pathPrefix, ...issue.path] : issue.path).join('.'),
    code: issue.code,
  }));
}

/**
 * Reads a 2xx body as JSON.
 *
 * A parse failure is SIGNALSTACK_BAD_RESPONSE. The SyntaxError is not kept as
 * the cause, because its message quotes part of the body, which can hold
 * participant data or a token. Other read errors are rethrown.
 *
 * @param operation - Operation name used in the message, e.g. `signalstack onboard`.
 * @throws The body read error when the body cannot be read at all.
 */
export async function readJsonBody(
  res: Response,
  operation: string,
): Promise<Result<unknown, UpstreamError>> {
  try {
    return ok(await res.json());
  } catch (e) {
    if (!(e instanceof SyntaxError)) throw e;
    return err(
      new UpstreamError(`${operation} returned a body that is not JSON`, {
        code: 'SIGNALSTACK_BAD_RESPONSE',
      }),
    );
  }
}
