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
export type VerifyBlock =
  'none_selected' | 'many_selected' | 'nothing_new' | 'draft' | 'not_verifiable';

/** Message keys (`dashboard.verify.*`) explaining each {@link VerifyBlock}. */
export const VERIFY_BLOCK_KEYS: Record<VerifyBlock, string> = {
  none_selected: 'block_none_selected',
  many_selected: 'block_many_selected',
  nothing_new: 'error_nothing_to_check',
  draft: 'not_verifiable_draft',
  not_verifiable: 'error_not_verifiable',
};

/** The parts of a participant row that decide whether it can be verified. */
export interface VerifyCandidate {
  verification?: RowVerification | undefined;
  lifecycle_status?: string | undefined;
}

/**
 * Decides whether Verify can run on the selection; exactly one Verify-able profile is required.
 *
 * @param selected - The selected rows.
 */
export function verifyBlock(selected: readonly VerifyCandidate[]): VerifyBlock | null {
  if (selected.length === 0) return 'none_selected';
  if (selected.length > 1) return 'many_selected';
  const only = selected[0];
  if (only?.verification?.can_verify) return null;
  if (only?.verification?.status === 'verified') return 'nothing_new';
  return only?.lifecycle_status === 'draft' ? 'draft' : 'not_verifiable';
}

/**
 * Says why a single row cannot be verified at all, for the verify popup.
 *
 * @returns `draft` or `not_verifiable`, or `null` when Verify may run or the row only has nothing new.
 */
export function unverifiableReason(row: VerifyCandidate): 'draft' | 'not_verifiable' | null {
  const block = verifyBlock([row]);
  return block === 'draft' || block === 'not_verifiable' ? block : null;
}
