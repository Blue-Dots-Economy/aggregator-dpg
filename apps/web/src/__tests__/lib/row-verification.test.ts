import { describe, it, expect } from 'vitest';
import {
  parseRowVerification,
  parseVerificationCounts,
  unverifiableReason,
  verifyBlock,
  type RowVerification,
} from '@/lib/row-verification';

const row = (over: Partial<RowVerification> = {}): RowVerification => ({
  status: 'pending',
  can_verify: true,
  changed_fields: [],
  fields_to_check_again: [],
  ...over,
});

describe('parseRowVerification', () => {
  it('reads a block and ignores a missing or malformed one', () => {
    expect(parseRowVerification(row())).toEqual(row());
    expect(parseRowVerification(undefined)).toBeUndefined();
    expect(parseRowVerification({ status: 'not_applicable' })).toBeUndefined();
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

const pick = (over: Partial<RowVerification> = {}, lifecycle_status = 'live') => ({
  verification: row(over),
  lifecycle_status,
});

describe('verifyBlock', () => {
  it('needs exactly one selected profile', () => {
    expect(verifyBlock([])).toBe('none_selected');
    expect(verifyBlock([pick(), pick()])).toBe('many_selected');
  });

  it('allows a profile that can be verified', () => {
    expect(verifyBlock([pick()])).toBeNull();
  });

  it('explains a verified profile with nothing new, a draft, and anything else', () => {
    expect(verifyBlock([pick({ status: 'verified', can_verify: false })])).toBe('nothing_new');
    expect(verifyBlock([pick({ can_verify: false }, 'draft')])).toBe('draft');
    expect(verifyBlock([pick({ can_verify: false }, 'paused')])).toBe('not_verifiable');
    expect(verifyBlock([{}])).toBe('not_verifiable');
  });
});

describe('unverifiableReason', () => {
  it('names only the reasons a single row can never be verified', () => {
    expect(unverifiableReason(pick())).toBeNull();
    expect(unverifiableReason(pick({ status: 'verified', can_verify: false }))).toBeNull();
    expect(unverifiableReason(pick({ can_verify: false }, 'draft'))).toBe('draft');
    expect(unverifiableReason(pick({ can_verify: false }, 'paused'))).toBe('not_verifiable');
  });
});
