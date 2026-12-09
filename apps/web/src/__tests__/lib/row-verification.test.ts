import { describe, it, expect } from 'vitest';
import {
  parseRowVerification,
  parseVerificationCounts,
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

describe('verifyBlock', () => {
  it('needs exactly one selected profile', () => {
    expect(verifyBlock([])).toBe('none_selected');
    expect(verifyBlock([row(), row()])).toBe('many_selected');
  });

  it('allows a profile that can be verified', () => {
    expect(verifyBlock([row()])).toBeNull();
  });

  it('explains a verified profile with nothing new, and anything else', () => {
    expect(verifyBlock([row({ status: 'verified', can_verify: false })])).toBe('nothing_new');
    expect(verifyBlock([row({ can_verify: false })])).toBe('not_verifiable');
    expect(verifyBlock([undefined])).toBe('not_verifiable');
  });
});
