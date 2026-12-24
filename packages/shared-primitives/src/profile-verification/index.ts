/**
 * Wire shapes for profile verification shared by the API and the web app (`@aggregator-dpg/shared-primitives`).
 *
 * @module shared-primitives/profile-verification
 */

import { z } from 'zod';

/**
 * One verification detail's state on the verify screen.
 *
 * `verified`: ticked. `check_again`: ticked, then changed by the participant. `not_checked`: filled,
 * never ticked. `not_added`: empty, so it cannot be ticked.
 */
export const VerificationFieldStateSchema = z.enum([
  'verified',
  'check_again',
  'not_checked',
  'not_added',
]);
export type VerificationFieldState = z.infer<typeof VerificationFieldStateSchema>;

/** One verification detail's state on the verify screen. */
export const VerificationScreenFieldSchema = z.object({
  state: VerificationFieldStateSchema,
  required: z.boolean(),
});
export type VerificationScreenField = z.infer<typeof VerificationScreenFieldSchema>;

/** One profile's verify screen, as `GET /v1/participants/:itemId/verification` returns it. */
export const VerificationScreenSchema = z.object({
  item_id: z.string(),
  values: z.record(z.string(), z.unknown()),
  status: z.enum(['pending', 'verified', 'not_applicable']),
  required: z.array(z.string()),
  optional: z.array(z.string()),
  missing_required: z.array(z.string()),
  changed_fields: z
    .array(z.string())
    .meta({ deprecated: true })
    .describe('Deprecated: required details in check_again; read fields instead.'),
  fields_to_check_again: z
    .array(z.string())
    .meta({ deprecated: true })
    .describe(
      'Deprecated: optional details in check_again, and not_checked details on a Verified profile; read fields instead.',
    ),
  verified_by: z.string().nullable(),
  verified_by_name: z.string().nullable(),
  verified_at: z.string().nullable(),
  review_version: z.string().nullable().meta({ deprecated: true }),
  fields: z
    .record(z.string(), VerificationScreenFieldSchema)
    .describe(
      'Each shown verification detail, by field name. Details hidden for this profile are left out.',
    ),
  needs_review: z
    .boolean()
    .describe('True when a filled detail is not ticked, or a ticked one changed.'),
  required_verified: z.number().int().min(0).describe('Required details ticked.'),
  required_total: z.number().int().min(0).describe('Required details shown for this profile.'),
  signed_at: z
    .string()
    .nullable()
    .describe('When the current record was signed; null while Pending.'),
});
export type VerificationScreen = z.infer<typeof VerificationScreenSchema>;

/** Answer of `POST /v1/participants/:itemId/verify`. */
export const VerifySaveResponseSchema = z.object({
  status: z.enum(['pending', 'verified']),
  verified_at: z.string().describe('When this save was made.'),
  signed: z.boolean().describe('Whether this save signed a new record.'),
  signed_at: z
    .string()
    .nullable()
    .describe('When the current record was signed; null while Pending.'),
  verified_fields: z.array(z.string()).describe('Details ticked after this save.'),
});
export type VerifySaveResponse = z.infer<typeof VerifySaveResponseSchema>;
