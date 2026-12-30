import { describe, it, expect } from 'vitest';
import { isLocaleCode, LOCALE_CODE_PATTERN } from '../locale/index.js';

describe('isLocaleCode', () => {
  it('accepts lower-case ISO 639 codes', () => {
    expect(['en', 'hi', 'kok'].every(isLocaleCode)).toBe(true);
  });

  it('refuses anything that could leave a file name', () => {
    expect(['', 'EN', 'hi-IN', '../hi', 'hindi', 'h'].some(isLocaleCode)).toBe(false);
    expect(LOCALE_CODE_PATTERN.test('hi.json')).toBe(false);
  });
});
