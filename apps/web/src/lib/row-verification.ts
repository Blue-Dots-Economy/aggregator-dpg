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
  can_revoke: z.boolean().optional(),
  changed_fields: z.array(z.string()),
  fields_to_check_again: z.array(z.string()),
  required_verified: z.number().int().min(0),
  has_check_again: z.boolean(),
  needs_review: z.boolean(),
  verified_fields: z.array(z.string()),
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

/** The note under a row's verification pill, worked out from the row alone. */
export type RowNote =
  'not_checked_yet' | 'check_again' | 'new_detail' | 'to_check' | 'required_missing' | 'draft';

/** Message keys (`dashboard.verify.*`) for each {@link RowNote}. */
export const ROW_NOTE_KEYS: Record<RowNote, string> = {
  not_checked_yet: 'note_not_checked_yet',
  check_again: 'note_check_again',
  new_detail: 'note_new_detail',
  to_check: 'note_to_check',
  required_missing: 'note_required_missing',
  draft: 'note_draft',
};

/**
 * Picks a row's note; a Verified row with nothing new to check has none.
 *
 * A Pending row with every required detail ticked reads as to check, since one save verifies it.
 *
 * @param verification - The row's verification block.
 * @param lifecycle - The profile's lifecycle status.
 * @param requiredFields - The profile type's required details, from the verification config.
 */
export function rowNote(
  verification: RowVerification,
  lifecycle: string | undefined,
  requiredFields: readonly string[],
): RowNote | null {
  if (lifecycle === 'draft') return 'draft';
  if (verification.has_check_again) return 'check_again';
  if (verification.status === 'verified') return verification.needs_review ? 'new_detail' : null;
  if (verification.verified_fields.length === 0) return 'not_checked_yet';
  if (verification.needs_review) return 'to_check';
  const missing = requiredFields.some((field) => !verification.verified_fields.includes(field));
  return missing ? 'required_missing' : 'to_check';
}

/** Why the Verify action is unavailable for the current selection, or `null` when it is available. */
export type VerifyBlock = 'none_selected' | 'many_selected' | 'draft' | 'not_verifiable';

/** Message keys (`dashboard.verify.*`) explaining each {@link VerifyBlock}. */
export const VERIFY_BLOCK_KEYS: Record<VerifyBlock, string> = {
  none_selected: 'block_none_selected',
  many_selected: 'block_many_selected',
  draft: 'not_verifiable_draft',
  not_verifiable: 'error_not_verifiable',
};

/** The parts of a participant row that decide whether it can be verified. */
export interface VerifyCandidate {
  verification?: RowVerification | undefined;
  lifecycle_status?: string | undefined;
}

/** What the toolbar action does for the selection: tick details, or take ticks off a Verified profile. */
export type VerifyAction = 'verify' | 'revoke';

/**
 * Picks the toolbar action: Revoke when exactly one Verified profile is selected, else Verify.
 *
 * @param selected - The selected rows.
 */
export function verifyAction(selected: readonly VerifyCandidate[]): VerifyAction {
  return selected.length === 1 && selected[0]?.verification?.status === 'verified'
    ? 'revoke'
    : 'verify';
}

/**
 * Decides whether the verify popup can open for the selection: exactly one live profile with verification on.
 *
 * A Verified profile opens too, so a coordinator can remove a tick. A draft with a tick opens only for that.
 *
 * @param selected - The selected rows.
 */
export function verifyBlock(selected: readonly VerifyCandidate[]): VerifyBlock | null {
  if (selected.length === 0) return 'none_selected';
  if (selected.length > 1) return 'many_selected';
  const only = selected[0];
  if (only?.lifecycle_status === 'draft') {
    const revocable = only.verification?.can_revoke ?? only.verification?.status === 'verified';
    return revocable ? null : 'draft';
  }
  return only?.verification && (only.lifecycle_status ?? 'live') === 'live'
    ? null
    : 'not_verifiable';
}
