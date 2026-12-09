/**
 * Process-wide credential service for bulk-upload verification (`@aggregator-dpg/worker`).
 *
 * @module apps/worker/services/credential-service
 */

import type { CredentialServiceVerificationBase } from '@aggregator-dpg/profile-verification/interface';
import { createCredentialServiceHolder } from '@aggregator-dpg/profile-verification/config';
import { logger } from '../logger.js';
import { config } from '../config.js';

const holder = createCredentialServiceHolder(config, logger);

/**
 * Checks the credential-service settings at boot.
 *
 * @throws ConfigError when the settings are incomplete, or missing while verification is on.
 */
export function assertCredentialServiceConfig(verificationOn: boolean): void {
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
