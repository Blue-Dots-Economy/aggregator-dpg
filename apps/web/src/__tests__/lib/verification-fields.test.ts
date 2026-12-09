import { describe, it, expect } from 'vitest';
import { fieldLabel, formatFieldValue } from '@/lib/verification-fields';

describe('fieldLabel', () => {
  it('turns a key into a sentence-case label', () => {
    expect(fieldLabel('alternate_phone')).toBe('Alternate phone');
    expect(fieldLabel('date-of-birth')).toBe('Date of birth');
  });

  it('keeps a key made only of separators', () => {
    expect(fieldLabel('__')).toBe('__');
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
