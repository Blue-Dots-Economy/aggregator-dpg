import { afterEach, describe, expect, it } from 'vitest';
import { SunbirdRcCredentialService } from '@aggregator-dpg/profile-verification/sunbird-rc';
import { config } from '../config.js';
import {
  _setCredentialService,
  assertCredentialServiceConfig,
  getCredentialService,
} from './credential-service.js';

const saved = {
  CREDENTIAL_SERVICE: config.CREDENTIAL_SERVICE,
  SUNBIRD_RC_URL: config.SUNBIRD_RC_URL,
  SUNBIRD_RC_DID_HOST: config.SUNBIRD_RC_DID_HOST,
};

function configure(over: Partial<typeof saved>): void {
  Object.assign(config, { ...saved, ...over });
  _setCredentialService(undefined);
}

describe('credential service', () => {
  afterEach(() => configure({}));

  it('is null when nothing is configured', () => {
    configure({
      CREDENTIAL_SERVICE: undefined,
      SUNBIRD_RC_URL: undefined,
      SUNBIRD_RC_DID_HOST: undefined,
    });
    expect(getCredentialService()).toBeNull();
  });

  it('is built from the env on first use', () => {
    configure({
      CREDENTIAL_SERVICE: 'sunbird-rc',
      SUNBIRD_RC_URL: 'http://sunbird.local:3332',
      SUNBIRD_RC_DID_HOST: 'sunbird.local',
    });
    expect(getCredentialService()).toBeInstanceOf(SunbirdRcCredentialService);
  });

  it('is null, not a crash, when the settings are incomplete', () => {
    configure({ CREDENTIAL_SERVICE: 'sunbird-rc', SUNBIRD_RC_URL: undefined });
    expect(getCredentialService()).toBeNull();
  });

  it('refuses to boot with verification on and no service configured', () => {
    configure({
      CREDENTIAL_SERVICE: undefined,
      SUNBIRD_RC_URL: undefined,
      SUNBIRD_RC_DID_HOST: undefined,
    });
    expect(() => assertCredentialServiceConfig(true)).toThrow(/required when verification is on/);
    expect(() => assertCredentialServiceConfig(false)).not.toThrow();
  });
});
