/**
 * The content hash of a verification config (`@aggregator-dpg/network-config`).
 *
 * The API stores the hash beside each config. It refuses a second active
 * config with the same content, and it tells which attribute set a credential
 * was issued with. This module uses `node:crypto`, so it is for server code
 * only.
 *
 * @module @aggregator-dpg/network-config/verification-config-hash
 */

import { createHash } from 'node:crypto';

/**
 * A value `canonicalJson` can write: text, a boolean, or lists and objects of them.
 *
 * Numbers and null are left out because a config's hashed content has none,
 * and RFC 8785 number formatting needs more rules.
 */
export type CanonicalValue =
  string | boolean | readonly CanonicalValue[] | { readonly [key: string]: CanonicalValue };

/** The parts of a config that make up its content hash. */
export interface VerificationConfigHashInput {
  readonly config_type: string;
  readonly profile_type: string;
  readonly schema_version: string;
  readonly attributes: readonly { readonly key: string; readonly required: boolean }[];
}

/** Orders two strings by UTF-16 code unit, the order RFC 8785 sets for object keys. */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

function isList(value: CanonicalValue): value is readonly CanonicalValue[] {
  return Array.isArray(value);
}

/**
 * Writes a value as canonical JSON (RFC 8785, JCS).
 *
 * Object keys are sorted by UTF-16 code unit, lists keep their order, and
 * there is no whitespace. Two equal values always give the same text, so the
 * text can be hashed.
 *
 * @param value - Text, a boolean, or lists and objects of them.
 * @returns The canonical JSON text.
 */
export function canonicalJson(value: CanonicalValue): string {
  // JSON.stringify escapes strings the way RFC 8785 requires.
  if (typeof value === 'string' || typeof value === 'boolean') return JSON.stringify(value);
  if (isList(value)) return `[${value.map((entry) => canonicalJson(entry)).join(',')}]`;
  const members = Object.entries(value)
    .sort(([a], [b]) => byCodeUnit(a, b))
    .map(([key, member]) => `${JSON.stringify(key)}:${canonicalJson(member)}`);
  return `{${members.join(',')}}`;
}

/**
 * Computes the content hash of a verification config.
 *
 * The hash covers the config type, the profile type, the schema version and
 * each attribute's key and required flag. The order of the attributes does
 * not change it. Name, description, settings and any other field are not part
 * of it.
 *
 * @param config - The config, or any object with these four fields.
 * @returns The SHA-256 of the canonical JSON, as 64 lower-case hex characters.
 */
export function verificationConfigHash(config: VerificationConfigHashInput): string {
  const attributes = config.attributes
    .map(({ key, required }) => ({ key, required }))
    // The flag breaks a tie so repeated keys also hash the same in any order.
    .sort((a, b) => byCodeUnit(a.key, b.key) || Number(a.required) - Number(b.required));
  const canonical = canonicalJson({
    config_type: config.config_type,
    profile_type: config.profile_type,
    schema_version: config.schema_version,
    attributes,
  });
  return createHash('sha256').update(canonical, 'utf8').digest('hex');
}
