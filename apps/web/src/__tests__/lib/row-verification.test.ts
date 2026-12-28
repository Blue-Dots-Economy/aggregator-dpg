import { describe, it, expect } from 'vitest';
import {
  parseRowVerification,
  parseVerificationCounts,
  rowNote,
  verifyAction,
  verifyBlock,
  type RowVerification,
} from '@/lib/row-verification';

const row = (over: Partial<RowVerification> = {}): RowVerification => ({
  status: 'pending',
  can_verify: true,
  changed_fields: [],
  fields_to_check_again: [],
  required_verified: 0,
  has_check_again: false,
  needs_review: true,
  verified_fields: [],
  ...over,
});

describe('parseRowVerification', () => {
  it('reads a block and ignores a missing or malformed one', () => {
    expect(parseRowVerification(row())).toEqual(row());
    expect(parseRowVerification(undefined)).toBeUndefined();
    expect(parseRowVerification({ status: 'not_applicable' })).toBeUndefined();
    const { verified_fields: _dropped, ...noFields } = row();
    expect(parseRowVerification(noFields)).toBeUndefined();
  });
});

describe('parseVerificationCounts', () => {
  it('reads the counts, or null when verification is off', () => {
    expect(parseVerificationCounts({ verification: { needs_review: 2, verified: 5 } })).toEqual({
      needs_review: 2,
      verified: 5,
    });
    expect(parseVerificationCounts({ total_items: 3 })).toBeNull();
    expect(parseVerificationCounts(undefined)).toBeNull();
  });
});

const REQUIRED = ['name', 'phone'];

describe('rowNote', () => {
  it('says a draft is a draft before anything else', () => {
    expect(rowNote(row({ has_check_again: true }), 'draft', REQUIRED)).toBe('draft');
  });

  it('asks to check again when a ticked detail changed', () => {
    const changed = row({ has_check_again: true, verified_fields: ['name'] });
    expect(rowNote(changed, 'live', REQUIRED)).toBe('check_again');
    const verified = row({ status: 'verified', has_check_again: true });
    expect(rowNote(verified, 'live', REQUIRED)).toBe('check_again');
  });

  it('names a new detail on a Verified profile, and nothing when all is checked', () => {
    const fresh = row({ status: 'verified', needs_review: true });
    expect(rowNote(fresh, 'live', REQUIRED)).toBe('new_detail');
    const done = row({ status: 'verified', needs_review: false });
    expect(rowNote(done, 'live', REQUIRED)).toBeNull();
  });

  it('tells a Pending profile not checked yet from one part-way', () => {
    expect(rowNote(row(), 'live', REQUIRED)).toBe('not_checked_yet');
    expect(rowNote(row({ verified_fields: ['name'] }), undefined, REQUIRED)).toBe('to_check');
  });

  it('says a required detail is missing only when one is not ticked', () => {
    const partWay = row({ verified_fields: ['name'], needs_review: false });
    expect(rowNote(partWay, 'live', REQUIRED)).toBe('required_missing');
    const allTicked = row({ verified_fields: ['name', 'phone'], needs_review: false });
    expect(rowNote(allTicked, 'live', REQUIRED)).toBe('to_check');
    expect(rowNote(allTicked, 'live', ['name', 'phone', 'dob'])).toBe('required_missing');
  });
});

const pick = (over: Partial<RowVerification> = {}, lifecycle_status?: string) => ({
  verification: row(over),
  lifecycle_status,
});

describe('verifyBlock', () => {
  it('needs exactly one selected profile', () => {
    expect(verifyBlock([])).toBe('none_selected');
    expect(verifyBlock([pick(), pick()])).toBe('many_selected');
  });

  it('opens for a live profile, Pending or Verified, and when lifecycle is missing', () => {
    expect(verifyBlock([pick({}, 'live')])).toBeNull();
    expect(verifyBlock([pick({ status: 'verified', needs_review: false }, 'live')])).toBeNull();
    expect(verifyBlock([pick()])).toBeNull();
  });

  it('opens for a draft with a tick, so its ticks can be removed', () => {
    expect(
      verifyBlock([pick({ status: 'verified', needs_review: false, can_revoke: true }, 'draft')]),
    ).toBeNull();
    expect(
      verifyBlock([pick({ verified_fields: ['name'], can_revoke: true }, 'draft')]),
    ).toBeNull();
  });

  it('falls back to the Verified status when the row has no can_revoke', () => {
    expect(verifyBlock([pick({ status: 'verified', needs_review: false }, 'draft')])).toBeNull();
    expect(verifyBlock([pick({ verified_fields: ['name'] }, 'draft')])).toBe('draft');
  });

  it('blocks a draft with no tick to remove', () => {
    expect(verifyBlock([pick({ can_revoke: false }, 'draft')])).toBe('draft');
  });

  it('blocks a Pending draft, a profile that is not live, and one without verification', () => {
    expect(verifyBlock([pick({}, 'draft')])).toBe('draft');
    expect(verifyBlock([{ lifecycle_status: 'draft' }])).toBe('draft');
    expect(verifyBlock([pick({}, 'paused')])).toBe('not_verifiable');
    expect(verifyBlock([{ lifecycle_status: 'live' }])).toBe('not_verifiable');
  });
});

describe('verifyAction', () => {
  it('is Revoke for one Verified profile, live or draft', () => {
    expect(verifyAction([pick({ status: 'verified' }, 'live')])).toBe('revoke');
    expect(verifyAction([pick({ status: 'verified' }, 'draft')])).toBe('revoke');
  });

  it('is Verify for a Pending profile, an empty selection, or several profiles', () => {
    expect(verifyAction([pick({}, 'live')])).toBe('verify');
    expect(verifyAction([])).toBe('verify');
    expect(verifyAction([pick({ status: 'verified' }), pick({ status: 'verified' })])).toBe(
      'verify',
    );
    expect(verifyAction([{ lifecycle_status: 'live' }])).toBe('verify');
  });
});
