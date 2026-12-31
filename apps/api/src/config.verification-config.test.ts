/**
 * Unit tests for the verification config settings of the api app:
 * `VERIFICATION_CONFIG_CACHE_TTL_SECONDS`, `VERIFICATION_CONFIG_CACHE_TIMEOUT_MS`
 * and `CREDENTIAL_PROVIDERS`.
 */
import { describe, it, expect } from 'vitest';
import {
  config,
  CredentialProvidersSchema,
  VerificationConfigCacheTimeoutSchema,
} from './config.js';

describe('VERIFICATION_CONFIG_CACHE_TTL_SECONDS', () => {
  it('defaults to 300 seconds', () => {
    expect(config.VERIFICATION_CONFIG_CACHE_TTL_SECONDS).toBe(300);
  });
});

describe('VERIFICATION_CONFIG_CACHE_TIMEOUT_MS', () => {
  it('defaults to 250 milliseconds', () => {
    expect(config.VERIFICATION_CONFIG_CACHE_TIMEOUT_MS).toBe(250);
  });

  it.each(['0', '-5', '1.5', 'soon'])('refuses the value %s', (value) => {
    expect(VerificationConfigCacheTimeoutSchema.safeParse(value).success).toBe(false);
  });

  it('accepts a positive whole number', () => {
    expect(VerificationConfigCacheTimeoutSchema.parse('400')).toBe(400);
  });
});

describe('CREDENTIAL_PROVIDERS', () => {
  it('defaults to no providers', () => {
    expect(config.CREDENTIAL_PROVIDERS).toEqual([]);
    expect(CredentialProvidersSchema.parse(undefined)).toEqual([]);
    expect(CredentialProvidersSchema.parse(' , ')).toEqual([]);
  });

  it('reads the uses of each provider', () => {
    expect(
      CredentialProvidersSchema.parse('ooru:vc,snap-kyc:verification,acme:verification+vc'),
    ).toEqual([
      { key: 'ooru', uses: ['vc'] },
      { key: 'snap-kyc', uses: ['verification'] },
      { key: 'acme', uses: ['verification', 'vc'] },
    ]);
  });

  it('trims entries, drops empty ones and lists the uses in a fixed order', () => {
    expect(CredentialProvidersSchema.parse(' ooru : vc + verification ,, acme:vc ,')).toEqual([
      { key: 'ooru', uses: ['verification', 'vc'] },
      { key: 'acme', uses: ['vc'] },
    ]);
  });

  it('returns a frozen list of frozen entries', () => {
    const parsed = CredentialProvidersSchema.parse('ooru:vc');
    expect(Object.isFrozen(parsed)).toBe(true);
    expect(Object.isFrozen(parsed[0])).toBe(true);
    expect(Object.isFrozen(parsed[0]?.uses)).toBe(true);
  });

  it.each(['Ooru', 'ooru_issuer', 'ooru issuer', '-ooru', 'ooru-', 'a--b'])(
    'refuses the malformed key %s',
    (key) => {
      expect(CredentialProvidersSchema.safeParse(`ooru:vc,${key}:vc`).success).toBe(false);
    },
  );

  it.each([
    ['an entry without a use', 'ooru'],
    ['an entry with an empty use', 'ooru:'],
    ['an unknown use', 'ooru:kyc'],
    ['an unknown use beside a known one', 'ooru:vc+kyc'],
    ['a use given twice', 'ooru:vc+vc'],
    ['a second colon', 'ooru:vc:verification'],
    ['a key given twice', 'ooru:vc,ooru:verification'],
  ])('refuses %s', (_name, value) => {
    const parsed = CredentialProvidersSchema.safeParse(value);
    expect(parsed.success).toBe(false);
    expect(parsed.error?.issues[0]?.message).toContain('CREDENTIAL_PROVIDERS');
  });
});
