import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { createCredentialService, credentialServiceConfigFields } from '../config.js';
import { SunbirdRcCredentialService } from '../sunbird-rc.js';

const parse = (env: Record<string, string>) => z.object(credentialServiceConfigFields).parse(env);

describe('createCredentialService', () => {
  it('builds nothing when unset and verification is off', () => {
    expect(createCredentialService(parse({}), false)).toEqual({ success: true, value: null });
  });

  it('refuses to start when verification is on and a setting is missing', () => {
    const result = createCredentialService(parse({ CREDENTIAL_SERVICE: 'sunbird-rc' }), true);
    expect(result.success).toBe(false);
  });

  it('builds the Sunbird RC adapter when configured', () => {
    const result = createCredentialService(
      parse({
        CREDENTIAL_SERVICE: 'sunbird-rc',
        SUNBIRD_RC_URL: 'http://identity:3332',
        SUNBIRD_RC_DID_HOST: 'localhost:3332',
      }),
      true,
    );
    expect(result.success && result.value).toBeInstanceOf(SunbirdRcCredentialService);
  });

  it('refuses a provider other than sunbird-rc and a DID host with a path', () => {
    expect(() => parse({ CREDENTIAL_SERVICE: 'ooru' })).toThrow();
    expect(() => parse({ SUNBIRD_RC_DID_HOST: 'host/path' })).toThrow();
  });
});
