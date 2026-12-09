/**
 * Process-wide credential service for bulk-upload verification (`@aggregator-dpg/worker`).
 *
 * Built on first use from the env alone, so a failed network-config load never leaves it unset.
 * `null` when no service is configured.
 *
 * @module apps/worker/services/credential-service
 */

import type { CredentialServiceVerificationBase } from '@aggregator-dpg/profile-verification/interface';
import { createCredentialService } from '@aggregator-dpg/profile-verification/config';
import { logger } from '../logger.js';
import { config } from '../config.js';

let service: CredentialServiceVerificationBase | null | undefined;

/**
 * Checks the credential-service settings at boot.
 *
 * @param verificationOn - Whether any domain has verification enabled; `false` when unknown.
 * @throws ConfigError when the settings are incomplete, or missing while verification is on.
 */
export function assertCredentialServiceConfig(verificationOn: boolean): void {
  const built = createCredentialService(config, verificationOn);
  if (!built.success) throw built.error;
  service ??= built.value;
}

/** Returns the credential service, or `null` when none is configured. */
export function getCredentialService(): CredentialServiceVerificationBase | null {
  if (service !== undefined) return service;
  const built = createCredentialService(config, false);
  if (!built.success) {
    logger.error({
      operation: 'credentialService.init',
      status: 'failure',
      code: built.error.code,
      error: built.error.message,
    });
    return null;
  }
  service = built.value;
  return service;
}

/** Test helper; injects a fake, `null` to disable, or `undefined` to build from the env again. */
export function _setCredentialService(
  s: CredentialServiceVerificationBase | null | undefined,
): void {
  service = s;
}
