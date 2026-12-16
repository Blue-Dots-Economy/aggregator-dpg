import { describe, it, expect } from 'vitest';
import { fieldLabel, fieldLabelList, formatFieldValue } from '@/lib/verification-fields';

describe('fieldLabel', () => {
  it('turns a key into a sentence-case label', () => {
    expect(fieldLabel('alternate_phone')).toBe('Alternate phone');
    expect(fieldLabel('date-of-birth')).toBe('Date of birth');
  });

  it('keeps a key made only of separators', () => {
    expect(fieldLabel('__')).toBe('__');
  });

  it("uses the field's schema title when there is one", () => {
    const labels = { phone: 'Mobile Number' };
    expect(fieldLabel('phone', labels)).toBe('Mobile Number');
    expect(fieldLabel('alternate_phone', labels)).toBe('Alternate phone');
  });

  it('joins several labels', () => {
    expect(fieldLabelList(['name', 'phone'], { name: 'Full Name' })).toBe('Full Name, Phone');
  });
});

describe('formatFieldValue', () => {
  it('shows a dash for an empty value', () => {
    expect(formatFieldValue(null)).toBe('—');
    expect(formatFieldValue(undefined)).toBe('—');
    expect(formatFieldValue('')).toBe('—');
  });

  it('joins lists and object values', () => {
    expect(formatFieldValue(['a', 2, true])).toBe('a, 2, true');
    expect(formatFieldValue({ city: 'Pune', pin: 411001 })).toBe('Pune, 411001');
  });
});
