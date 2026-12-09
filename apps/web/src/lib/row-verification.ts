/**
 * Reads the verification parts of the participant-list payload (web app).
 *
 * @module apps/web/src/lib/row-verification
 */

import { z } from 'zod';

/** A row's verification block, as the dashboard returns it when verification is on. */
export const RowVerificationSchema = z.object({
  status: z.enum(['pending', 'verified']),
  can_verify: z.boolean(),
  changed_fields: z.array(z.string()),
  fields_to_check_again: z.array(z.string()),
  verified_at: z.string().nullable().optional(),
  verified_by: z.string().nullable().optional(),
  verified_by_name: z.string().nullable().optional(),
});
export type RowVerification = z.infer<typeof RowVerificationSchema>;

/** Tab counts over the coordinator's whole list. */
export const VerificationCountsSchema = z.object({
  needs_review: z.number(),
  verified: z.number(),
});
export type VerificationCounts = z.infer<typeof VerificationCountsSchema>;

/**
 * Parses a row's verification block.
 *
 * @returns The block, or `undefined` when verification is off for the row's domain.
 */
export function parseRowVerification(raw: unknown): RowVerification | undefined {
  const parsed = RowVerificationSchema.safeParse(raw);
  return parsed.success ? parsed.data : undefined;
}

/**
 * Parses the tab counts from a domain's rollup.
 *
 * @returns The counts, or `null` when the domain has verification off.
 */
export function parseVerificationCounts(rollup: unknown): VerificationCounts | null {
  const parsed = z.object({ verification: VerificationCountsSchema }).safeParse(rollup);
  return parsed.success ? parsed.data.verification : null;
}

/** Why the Verify action is unavailable for the current selection, or `null` when it is available. */
export type VerifyBlock = 'none_selected' | 'many_selected' | 'nothing_new' | 'not_verifiable';

/**
 * Decides whether Verify can run on the selection; exactly one Verify-able profile is required.
 *
 * @param selected - Verification blocks of the selected rows, `undefined` for a row without one.
 */
export function verifyBlock(selected: (RowVerification | undefined)[]): VerifyBlock | null {
  if (selected.length === 0) return 'none_selected';
  if (selected.length > 1) return 'many_selected';
  const only = selected[0];
  if (only?.can_verify) return null;
  return only?.status === 'verified' ? 'nothing_new' : 'not_verifiable';
}
