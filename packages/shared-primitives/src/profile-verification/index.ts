/**
 * Wire shapes for profile verification shared by the API and the web app (`@aggregator-dpg/shared-primitives`).
 *
 * @module shared-primitives/profile-verification
 */

import { z } from 'zod';

/** One profile's verify screen, as `GET /v1/participants/:itemId/verification` returns it. */
export const VerificationScreenSchema = z.object({
  item_id: z.string(),
  values: z.record(z.string(), z.unknown()),
  status: z.enum(['pending', 'verified', 'not_applicable']),
  required: z.array(z.string()),
  optional: z.array(z.string()),
  missing_required: z.array(z.string()),
  changed_fields: z.array(z.string()),
  fields_to_check_again: z.array(z.string()),
  verified_by: z.string().nullable(),
  verified_by_name: z.string().nullable(),
  verified_at: z.string().nullable(),
  review_version: z.string().nullable().meta({ deprecated: true }),
});
export type VerificationScreen = z.infer<typeof VerificationScreenSchema>;
