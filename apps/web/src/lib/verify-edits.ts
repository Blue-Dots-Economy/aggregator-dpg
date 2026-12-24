/**
 * Works out what a save from the verify popup will do (web app).
 *
 * @module apps/web/src/lib/verify-edits
 */

import type { VerificationScreen } from '../services/verification.service';

/** A pending change to one detail: tick it, or remove its tick. */
export type VerifyEdit = 'verify' | 'revoke';

/** A detail's state on the verify screen. */
export type FieldState = VerificationScreen['fields'][string]['state'];

/** What the profile becomes after the save. */
export type SaveResult =
  'nothing' | 'becomes_verified' | 'stays_verified' | 'back_to_pending' | 'stays_pending';

/** A save worked out from the screen and the coordinator's changes. */
export interface SavePlan {
  verify: string[];
  revoke: string[];
  result: SaveResult;
  /** Required details still unticked after the save. */
  requiredLeft: string[];
  /** Of {@link requiredLeft}, the details the participant has not filled in yet. */
  notAddedLeft: string[];
  /** Whether the save button is enabled. */
  canSave: boolean;
}

/** Whether a detail can take a tick: filled and unticked, or ticked and since edited. */
export function isTickable(state: FieldState | undefined): boolean {
  return state === 'not_checked' || state === 'check_again';
}

/**
 * Plans a save from the screen and the pending changes.
 *
 * @param screen - The verify screen as loaded.
 * @param edits - The coordinator's changes, by field name.
 */
export function planSave(
  screen: VerificationScreen,
  edits: Readonly<Record<string, VerifyEdit>>,
): SavePlan {
  const entries = Object.entries(edits);
  const verify = entries
    .filter(([, e]) => e === 'verify')
    .map(([f]) => f)
    .sort((a, b) => a.localeCompare(b));
  const revoke = entries
    .filter(([, e]) => e === 'revoke')
    .map(([f]) => f)
    .sort((a, b) => a.localeCompare(b));
  const ticked = (field: string) => {
    const edit = edits[field];
    if (edit) return edit === 'verify';
    return screen.fields[field]?.state === 'verified';
  };
  const requiredLeft = Object.entries(screen.fields)
    .filter(([field, f]) => f.required && !ticked(field))
    .map(([field]) => field);
  const notAddedLeft = requiredLeft.filter((field) => screen.fields[field]?.state === 'not_added');
  const was = screen.status === 'verified';
  const after = requiredLeft.length === 0;
  const changed = entries.length > 0;
  let result: SaveResult = 'nothing';
  if (!was && after) result = 'becomes_verified';
  else if (changed && was && after) result = 'stays_verified';
  else if (changed && was) result = 'back_to_pending';
  else if (changed) result = 'stays_pending';
  return { verify, revoke, result, requiredLeft, notAddedLeft, canSave: result !== 'nothing' };
}

/**
 * Ticks every filled detail that has no tick and no pending change.
 *
 * @returns The changes with those details added.
 */
export function tickAllFilled(
  screen: VerificationScreen,
  edits: Readonly<Record<string, VerifyEdit>>,
): Record<string, VerifyEdit> {
  const next: Record<string, VerifyEdit> = { ...edits };
  for (const [field, f] of Object.entries(screen.fields)) {
    if (!next[field] && isTickable(f.state)) next[field] = 'verify';
  }
  return next;
}
