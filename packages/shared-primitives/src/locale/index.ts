/**
 * Language-code helpers shared by the packages that read translation files
 * (`@aggregator-dpg/shared-primitives`).
 *
 * @module @aggregator-dpg/shared-primitives
 */

/** A lower-case ISO 639 language code as used in translation file names: `en`, `hi`, `kok`. */
export const LOCALE_CODE_PATTERN = /^[a-z]{2,3}$/;

/**
 * Tells whether a value is a language code that is safe to use in a
 * translation file name (`locales/<code>.json`).
 *
 * @param value - Candidate code.
 * @returns `true` for a lower-case ISO 639 code.
 */
export function isLocaleCode(value: string): boolean {
  return LOCALE_CODE_PATTERN.test(value);
}
