/**
 * Phone checks for `@aggregator-dpg/worker`.
 *
 * Ported from develop for #1269. This release has no `PHONE_COUNTRIES`
 * setting, so the default country is develop's default (`IN`).
 *
 * @module @aggregator-dpg/worker
 */

import {
  ALL_PHONE_COUNTRIES,
  DEFAULT_PHONE_COUNTRIES,
  parsePhone,
  type PhoneParseResult,
} from '@aggregator-dpg/shared-primitives/phone';

/**
 * Reads a stored phone: any valid number in any country, so a person stored under
 * older, wider rules is still found.
 *
 * @param raw - The stored phone.
 * @returns The E.164 phone, or the reason it was refused.
 */
export function parseKnownPhone(raw: string): PhoneParseResult {
  return parsePhone(raw, {
    countries: [DEFAULT_PHONE_COUNTRIES[0], ...ALL_PHONE_COUNTRIES],
    kind: 'any',
  });
}
