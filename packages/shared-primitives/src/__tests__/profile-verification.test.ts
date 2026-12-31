import { describe, it, expect } from 'vitest';
import { VerificationScreenSchema } from '../profile-verification/index.js';

const screen = {
  item_id: 'item-1',
  values: { name: 'Asha' },
  status: 'pending',
  required: ['name'],
  optional: [],
  missing_required: [],
  changed_fields: [],
  fields_to_check_again: [],
  verified_by: null,
  verified_by_name: null,
  verified_at: null,
  review_version: 'rv-1',
  fields: { name: { state: 'not_checked', required: true } },
  needs_review: true,
  required_verified: 0,
  required_total: 1,
  signed_at: null,
};

describe('VerificationScreenSchema', () => {
  it('accepts a verify screen', () => {
    expect(VerificationScreenSchema.parse(screen)).toEqual(screen);
  });

  it('refuses an unknown status and a missing review version key', () => {
    expect(VerificationScreenSchema.safeParse({ ...screen, status: 'done' }).success).toBe(false);
    const { review_version: _omit, ...rest } = screen;
    expect(VerificationScreenSchema.safeParse(rest).success).toBe(false);
  });
});
