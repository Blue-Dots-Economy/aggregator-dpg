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
  });

  it('trims entries, drops empty ones and removes repeats', () => {
    expect(CredentialProvidersSchema.parse(' ooru , cred-issuer-2,,ooru ,')).toEqual([
      'ooru',
      'cred-issuer-2',
    ]);
  });

  it('returns a frozen list', () => {
    expect(Object.isFrozen(CredentialProvidersSchema.parse('ooru'))).toBe(true);
  });

  it.each(['Ooru', 'ooru_issuer', 'ooru issuer', '-ooru', 'ooru-', 'a--b'])(
    'refuses the malformed key %s',
    (key) => {
      const parsed = CredentialProvidersSchema.safeParse(`ooru,${key}`);
      expect(parsed.success).toBe(false);
    },
  );
});
