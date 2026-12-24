import { describe, it, expect } from 'vitest';
import { isTickable, planSave, tickAllFilled, type FieldState } from '@/lib/verify-edits';
import type { VerificationScreen } from '@/services/verification.service';

function screenOf(
  fields: Record<string, [FieldState, boolean]>,
  status: 'pending' | 'verified' = 'pending',
): VerificationScreen {
  const entries = Object.entries(fields);
  return {
    item_id: 'item-1',
    values: {},
    status,
    required: entries.filter(([, [, r]]) => r).map(([f]) => f),
    optional: entries.filter(([, [, r]]) => !r).map(([f]) => f),
    missing_required: [],
    changed_fields: [],
    fields_to_check_again: [],
    verified_by: null,
    verified_by_name: null,
    verified_at: null,
    review_version: 'rv-1',
    fields: Object.fromEntries(entries.map(([f, [state, required]]) => [f, { state, required }])),
    needs_review: false,
    required_verified: 0,
    required_total: 0,
    signed_at: null,
  };
}

describe('isTickable', () => {
  it('takes a tick only on a filled detail without a current tick', () => {
    expect(isTickable('not_checked')).toBe(true);
    expect(isTickable('check_again')).toBe(true);
    expect(isTickable('verified')).toBe(false);
    expect(isTickable('not_added')).toBe(false);
    expect(isTickable(undefined)).toBe(false);
  });
});

describe('planSave', () => {
  const pending = screenOf({
    name: ['verified', true],
    phone: ['not_checked', true],
    dob: ['check_again', true],
    skills: ['not_checked', false],
  });

  it('has nothing to save without a change on a Pending profile with details left', () => {
    expect(planSave(pending, {})).toEqual({
      verify: [],
      revoke: [],
      result: 'nothing',
      requiredLeft: ['phone', 'dob'],
      notAddedLeft: [],
      canSave: false,
    });
  });

  it('stays Pending while a required detail is unticked, listing the ticks sorted', () => {
    const plan = planSave(pending, { skills: 'verify', phone: 'verify' });
    expect(plan).toMatchObject({
      verify: ['phone', 'skills'],
      result: 'stays_pending',
      requiredLeft: ['dob'],
      canSave: true,
    });
  });

  it('becomes Verified once every required detail is ticked', () => {
    expect(planSave(pending, { phone: 'verify', dob: 'verify' }).result).toBe('becomes_verified');
  });

  it('becomes Verified with no change when every required detail is already ticked', () => {
    const ready = screenOf({ name: ['verified', true], skills: ['not_checked', false] });
    expect(planSave(ready, {})).toMatchObject({ result: 'becomes_verified', canSave: true });
  });

  it('does not count a removed tick as ticked', () => {
    expect(planSave(pending, { name: 'revoke', phone: 'verify', dob: 'verify' })).toMatchObject({
      revoke: ['name'],
      result: 'stays_pending',
      requiredLeft: ['name'],
    });
  });

  describe('on a Verified profile', () => {
    const done = screenOf(
      { name: ['verified', true], skills: ['verified', false], email: ['not_checked', false] },
      'verified',
    );

    it('has nothing to save without a change', () => {
      expect(planSave(done, {})).toMatchObject({ result: 'nothing', canSave: false });
    });

    it('stays Verified when an optional detail changes', () => {
      expect(planSave(done, { skills: 'revoke' }).result).toBe('stays_verified');
      expect(planSave(done, { email: 'verify' }).result).toBe('stays_verified');
    });

    it('goes back to Pending when a required tick is removed', () => {
      expect(planSave(done, { name: 'revoke' })).toMatchObject({
        result: 'back_to_pending',
        requiredLeft: ['name'],
      });
    });
  });
});

describe('planSave notAddedLeft', () => {
  it('lists the required details the participant has not filled in', () => {
    const screen = screenOf({
      name: ['not_checked', true],
      email: ['not_added', true],
      skills: ['not_added', false],
    });
    expect(planSave(screen, { name: 'verify' })).toMatchObject({
      requiredLeft: ['email'],
      notAddedLeft: ['email'],
    });
  });
});

describe('tickAllFilled', () => {
  it('ticks each tickable detail and keeps the changes already made', () => {
    const screen = screenOf({
      name: ['verified', true],
      phone: ['not_checked', true],
      dob: ['check_again', true],
      email: ['not_added', true],
      skills: ['not_checked', false],
    });
    expect(tickAllFilled(screen, { name: 'revoke', skills: 'revoke' })).toEqual({
      name: 'revoke',
      skills: 'revoke',
      phone: 'verify',
      dob: 'verify',
    });
  });
});
