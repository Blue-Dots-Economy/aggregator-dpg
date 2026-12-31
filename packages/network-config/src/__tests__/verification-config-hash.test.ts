// The content hash of a verification config and its canonical JSON.

import { describe, it, expect } from 'vitest';
import { canonicalJson, verificationConfigHash } from '../verification-config-hash.js';

const content = {
  config_type: 'vc',
  profile_type: 'seeker',
  schema_version: 'profile_1.0',
  attributes: [
    { key: 'name', required: true },
    { key: 'phone', required: true },
    { key: 'location', required: false },
  ],
} as const;

/** SHA-256 of `CANONICAL`, computed outside this package with `shasum -a 256`. */
const KNOWN_HASH = '1dca8a71a96ca35dd44b37002ae5b148775ab81c3eb07a488dd3713870542815';

/** The canonical JSON of `content`, written by hand. */
const CANONICAL =
  '{"attributes":[{"key":"location","required":false},{"key":"name","required":true},' +
  '{"key":"phone","required":true}],"config_type":"vc","profile_type":"seeker",' +
  '"schema_version":"profile_1.0"}';

describe('canonicalJson', () => {
  it('sorts object keys and writes no whitespace', () => {
    expect(canonicalJson({ b: 'two', a: true, c: [false, 'x'] })).toBe(
      '{"a":true,"b":"two","c":[false,"x"]}',
    );
  });

  it('keeps array order and sorts keys at every depth', () => {
    expect(canonicalJson([{ z: 'last', a: 'first' }, { m: { y: false, b: 'in' } }])).toBe(
      '[{"a":"first","z":"last"},{"m":{"b":"in","y":false}}]',
    );
  });

  it('sorts keys by UTF-16 code unit, so upper case comes before lower case', () => {
    expect(canonicalJson({ a: 'x', B: 'y', _: 'z' })).toBe('{"B":"y","_":"z","a":"x"}');
  });

  it('escapes strings as JSON does and leaves other characters as they are', () => {
    expect(canonicalJson({ k: 'a"b\\c\nd\u0001é' })).toBe('{"k":"a\\"b\\\\c\\nd\\u0001é"}');
  });

  it('writes empty objects and arrays', () => {
    expect(canonicalJson({ a: [], b: {} })).toBe('{"a":[],"b":{}}');
  });
});

describe('verificationConfigHash', () => {
  it('returns the known hash of a fixed config', () => {
    expect(verificationConfigHash(content)).toBe(KNOWN_HASH);
  });

  it('returns 64 lower-case hex characters', () => {
    expect(verificationConfigHash(content)).toMatch(/^[0-9a-f]{64}$/);
  });

  it('is the same for any attribute order', () => {
    const [first, second, third] = content.attributes;
    expect(verificationConfigHash({ ...content, attributes: [third, first, second] })).toBe(
      KNOWN_HASH,
    );
    expect(verificationConfigHash({ ...content, attributes: [second, third, first] })).toBe(
      KNOWN_HASH,
    );
  });

  it('does not reorder the attributes it was given', () => {
    const attributes = [...content.attributes];
    verificationConfigHash({ ...content, attributes });
    expect(attributes.map((a) => a.key)).toEqual(['name', 'phone', 'location']);
  });

  it('ignores name, description, settings and extra attribute fields', () => {
    const withExtras = {
      ...content,
      name: 'Seeker credential',
      description: 'Details',
      settings: { credential_provider: 'ooru' },
      attributes: content.attributes.map((a) => ({ ...a, label: a.key.toUpperCase() })),
    };
    expect(verificationConfigHash(withExtras)).toBe(KNOWN_HASH);
  });

  it('changes with the config type', () => {
    expect(verificationConfigHash({ ...content, config_type: 'verification' })).not.toBe(
      KNOWN_HASH,
    );
  });

  it('changes with the profile type', () => {
    expect(verificationConfigHash({ ...content, profile_type: 'provider' })).not.toBe(KNOWN_HASH);
  });

  it('changes with the schema version', () => {
    expect(verificationConfigHash({ ...content, schema_version: 'profile_2.0' })).not.toBe(
      KNOWN_HASH,
    );
  });

  it('changes when a key is added, removed or replaced', () => {
    const [first, second, third] = content.attributes;
    const added = [...content.attributes, { key: 'email', required: false }];
    const removed = [first, second];
    const replaced = [first, second, { ...third, key: 'city' }];
    const hashes = [added, removed, replaced].map((attributes) =>
      verificationConfigHash({ ...content, attributes }),
    );
    expect(hashes).not.toContain(KNOWN_HASH);
    expect(new Set(hashes).size).toBe(hashes.length);
  });

  it('changes when a required flag changes', () => {
    const attributes = content.attributes.map((a) =>
      a.key === 'location' ? { ...a, required: true } : a,
    );
    expect(verificationConfigHash({ ...content, attributes })).not.toBe(KNOWN_HASH);
  });

  it('is the same for repeated keys in any order', () => {
    const one = [
      { key: 'name', required: true },
      { key: 'name', required: false },
    ];
    const other = [one[1], one[0]].flatMap((a) => (a ? [a] : []));
    expect(verificationConfigHash({ ...content, attributes: one })).toBe(
      verificationConfigHash({ ...content, attributes: other }),
    );
  });

  it('hashes an empty attribute list', () => {
    expect(verificationConfigHash({ ...content, attributes: [] })).toMatch(/^[0-9a-f]{64}$/);
  });

  it('hashes the canonical JSON written by hand', async () => {
    const { createHash } = await import('node:crypto');
    expect(createHash('sha256').update(CANONICAL, 'utf8').digest('hex')).toBe(KNOWN_HASH);
  });
});
