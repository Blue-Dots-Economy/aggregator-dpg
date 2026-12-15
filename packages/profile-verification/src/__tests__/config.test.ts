import { describe, it, expect, vi } from 'vitest';
import { z } from 'zod';
import {
  createCredentialService,
  createCredentialServiceHolder,
  credentialServiceConfigFields,
} from '../config.js';
import { CredentialServiceFake } from '../testing.js';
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

describe('credentialServiceConfigFields', () => {
  it('reads blank settings as unset', () => {
    const parsed = parse({ CREDENTIAL_SERVICE: '', SUNBIRD_RC_URL: '', SUNBIRD_RC_DID_HOST: '' });
    expect(parsed.CREDENTIAL_SERVICE).toBeUndefined();
    expect(parsed.SUNBIRD_RC_URL).toBeUndefined();
    expect(parsed.SUNBIRD_RC_DID_HOST).toBeUndefined();
    expect(createCredentialService(parsed, false)).toEqual({ success: true, value: null });
  });
});

describe('createCredentialServiceHolder', () => {
  const configured = () =>
    parse({
      CREDENTIAL_SERVICE: 'sunbird-rc',
      SUNBIRD_RC_URL: 'http://identity:3332',
      SUNBIRD_RC_DID_HOST: 'localhost:3332',
    });

  it('is null when nothing is configured', () => {
    expect(createCredentialServiceHolder(parse({}), { error: vi.fn() }).get()).toBeNull();
  });

  it('builds the service from the settings on first use and keeps it', () => {
    const holder = createCredentialServiceHolder(configured(), { error: vi.fn() });
    const first = holder.get();
    expect(first).toBeInstanceOf(SunbirdRcCredentialService);
    expect(holder.get()).toBe(first);
  });

  it('logs and returns null, not a crash, when the settings are incomplete', () => {
    const error = vi.fn();
    const holder = createCredentialServiceHolder(parse({ CREDENTIAL_SERVICE: 'sunbird-rc' }), {
      error,
    });
    expect(holder.get()).toBeNull();
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'CREDENTIAL_SERVICE_CONFIG_MISSING' }),
    );
  });

  it('refuses to boot with verification on and no service configured', async () => {
    const holder = createCredentialServiceHolder(parse({}), { error: vi.fn() });
    await expect(holder.assertConfig(async () => true)).rejects.toThrow(
      /required when verification is on/,
    );
    await expect(holder.assertConfig(async () => false)).resolves.toBeUndefined();
  });

  it('keeps the service the boot check built', async () => {
    const holder = createCredentialServiceHolder(configured(), { error: vi.fn() });
    await holder.assertConfig(async () => true);
    expect(holder.get()).toBeInstanceOf(SunbirdRcCredentialService);
  });

  it('logs and refuses to boot when the network config cannot be read', async () => {
    const error = vi.fn();
    const holder = createCredentialServiceHolder(configured(), { error });
    const failure = new Error('config.json unreachable');

    await expect(holder.assertConfig(() => Promise.reject(failure))).rejects.toBe(failure);
    expect(error).toHaveBeenCalledWith(
      {
        operation: 'credentialService.bootCheck',
        status: 'failure',
        error: 'config.json unreachable',
        error_type: 'Error',
      },
      'network config unreadable at boot; refusing to start',
    );
  });

  it('takes an injected service, and builds again after a reset', () => {
    const holder = createCredentialServiceHolder(configured(), { error: vi.fn() });
    const fake = new CredentialServiceFake();
    holder.set(fake);
    expect(holder.get()).toBe(fake);
    holder.set(null);
    expect(holder.get()).toBeNull();
    holder.set(undefined);
    expect(holder.get()).toBeInstanceOf(SunbirdRcCredentialService);
  });
});
