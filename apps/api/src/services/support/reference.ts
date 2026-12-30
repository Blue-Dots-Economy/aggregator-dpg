/**
 * Tracking reference of a contact-support submission (`@aggregator-dpg/api`).
 * The reference is returned to the submitter and sent with the support email.
 */

import { randomBytes } from 'node:crypto';

const REF_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789';

/**
 * Generates a support reference of the form `SUP-YYYYMMDD-XXXXXX`. The date is
 * UTC; the suffix is 6 uppercase alphanumeric characters from a cryptographic
 * source.
 *
 * @param now - Timestamp to derive the UTC date from. Defaults to `new Date()`.
 * @returns A new support reference string.
 */
export function generateSupportReference(now: Date = new Date()): string {
  const y = now.getUTCFullYear();
  const m = String(now.getUTCMonth() + 1).padStart(2, '0');
  const d = String(now.getUTCDate()).padStart(2, '0');
  // Rejection sampling avoids modulo bias (256 % 36 != 0), so every symbol is equally likely.
  const limit = Math.floor(256 / REF_ALPHABET.length) * REF_ALPHABET.length;
  let suffix = '';
  while (suffix.length < 6) {
    for (const b of randomBytes(6)) {
      if (b >= limit) continue;
      suffix += REF_ALPHABET[b % REF_ALPHABET.length];
      if (suffix.length === 6) break;
    }
  }
  return `SUP-${y}${m}${d}-${suffix}`;
}
