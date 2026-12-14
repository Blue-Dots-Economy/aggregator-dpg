import { describe, it, expect, vi, beforeEach } from 'vitest';

const getNetworkConfig = vi.fn();
const verificationEnabledAnywhere = vi.fn();

vi.mock('./network-config.js', () => ({ getNetworkConfig }));
vi.mock('@aggregator-dpg/network-config/interface', () => ({ verificationEnabledAnywhere }));

const { assertCredentialServiceConfig } = await import('./credential-service.js');
const { logger } = await import('../logger.js');

describe('assertCredentialServiceConfig', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    getNetworkConfig.mockReset();
    verificationEnabledAnywhere.mockReset();
  });

  it('refuses to start when the network config cannot be read', async () => {
    const failure = new Error('config.json unreachable');
    getNetworkConfig.mockRejectedValue(failure);
    const error = vi.spyOn(logger, 'error').mockImplementation(() => undefined);

    await expect(assertCredentialServiceConfig()).rejects.toBe(failure);
    expect(verificationEnabledAnywhere).not.toHaveBeenCalled();
    expect(error).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'credentialService.bootCheck',
        status: 'failure',
        error: 'config.json unreachable',
      }),
      'network config unreadable at boot; refusing to start',
    );
  });

  it('starts when the config is readable and verification is off', async () => {
    const networkConfig = { domains: [] };
    getNetworkConfig.mockResolvedValue(networkConfig);
    verificationEnabledAnywhere.mockReturnValue(false);

    await expect(assertCredentialServiceConfig()).resolves.toBeUndefined();
    expect(verificationEnabledAnywhere).toHaveBeenCalledWith(networkConfig);
  });
});
