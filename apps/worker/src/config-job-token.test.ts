import { describe, it, expect } from 'vitest';
import { assertJobTokenConfig } from './config.js';

const key = Buffer.alloc(32).toString('base64');
const full = {
  JOB_TOKEN_KEY: key,
  KEYCLOAK_URL: 'http://kc',
  KEYCLOAK_REALM: 'bluedots',
  JOB_TOKEN_CLIENT_SECRET: 's',
  JOB_TOKEN_REQUIRED: false,
};

describe('assertJobTokenConfig (worker)', () => {
  it('passes when job tokens are off', () => {
    expect(() =>
      assertJobTokenConfig({
        ...full,
        JOB_TOKEN_KEY: undefined,
        JOB_TOKEN_CLIENT_SECRET: undefined,
      }),
    ).not.toThrow();
  });

  it('passes when everything a refresh needs is set', () => {
    expect(() => assertJobTokenConfig(full)).not.toThrow();
  });

  it('names what is missing', () => {
    expect(() =>
      assertJobTokenConfig({
        ...full,
        KEYCLOAK_REALM: undefined,
        JOB_TOKEN_CLIENT_SECRET: undefined,
      }),
    ).toThrow('JOB_TOKEN_KEY is set but KEYCLOAK_REALM, JOB_TOKEN_CLIENT_SECRET is not');
  });

  it('refuses JOB_TOKEN_REQUIRED without a key', () => {
    expect(() =>
      assertJobTokenConfig({ ...full, JOB_TOKEN_KEY: undefined, JOB_TOKEN_REQUIRED: true }),
    ).toThrow('JOB_TOKEN_REQUIRED=true needs JOB_TOKEN_KEY');
  });
});
