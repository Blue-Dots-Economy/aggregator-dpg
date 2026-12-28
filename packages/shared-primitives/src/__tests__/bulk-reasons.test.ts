import { describe, expect, it } from 'vitest';
import { BULK_UPLOAD_FAILURE_REASONS } from '../bulk-reasons/index.js';

describe('BULK_UPLOAD_FAILURE_REASONS', () => {
  it('lists each code once, without a detail suffix', () => {
    expect(new Set(BULK_UPLOAD_FAILURE_REASONS).size).toBe(BULK_UPLOAD_FAILURE_REASONS.length);
    for (const code of BULK_UPLOAD_FAILURE_REASONS) expect(code).toMatch(/^[a-z_]+$/);
  });
});
