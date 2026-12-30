import { describe, it, expect } from 'vitest';
import { generateSupportReference } from '../reference.js';

describe('generateSupportReference', () => {
  it('formats SUP-YYYYMMDD-XXXXXX using the UTC date', () => {
    const ref = generateSupportReference(new Date('2026-07-13T23:30:00.000Z'));
    expect(ref).toMatch(/^SUP-20260713-[A-Z0-9]{6}$/);
  });

  it('produces distinct suffixes across calls', () => {
    const a = generateSupportReference();
    const b = generateSupportReference();
    // 36^6 space — collision is astronomically unlikely.
    expect(a).not.toBe(b);
  });
});
