/**
 * Process-wide credential service for bulk-upload verification (`@aggregator-dpg/worker`).
 *
 * @module apps/worker/services/credential-service
 */

import type { CredentialServiceVerificationBase } from '@aggregator-dpg/profile-verification/interface';
import { createCredentialServiceHolder } from '@aggregator-dpg/profile-verification/config';
import { logger } from '../logger.js';
import { config } from '../config.js';
import { getNetworkConfig } from './network-config.js';
import { verificationEnabledAnywhere } from '@aggregator-dpg/network-config/interface';
import { errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';

const holder = createCredentialServiceHolder(config, logger);

/**
 * Checks the credential-service settings against the network config at boot.
 *
 * @throws When the network config cannot be read, or the settings are incomplete or missing
 *   while verification is on.
 */
export async function assertCredentialServiceConfig(): Promise<void> {
  let verificationOn: boolean;
  try {
    verificationOn = verificationEnabledAnywhere(await getNetworkConfig());
  } catch (err) {
    logger.error(
      {
        operation: 'credentialService.bootCheck',
        status: 'failure',
        error: errorMessage(err),
        error_type: errorType(err),
      },
      'network config unreadable at boot; refusing to start',
    );
    throw err;
  }
  holder.assertConfig(verificationOn);
}

/** Returns the credential service, or `null` when none is configured. */
export function getCredentialService(): CredentialServiceVerificationBase | null {
  return holder.get();
}

/** Test helper; injects a fake, `null` to disable, or `undefined` to build from the env again. */
export function _setCredentialService(
  s: CredentialServiceVerificationBase | null | undefined,
): void {
  holder.set(s);
}
