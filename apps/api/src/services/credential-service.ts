/**
 * Process-wide credential service for profile verification (`@aggregator-dpg/api`).
 *
 * Built once at boot from the env and `config.json`. `null` when verification is
 * off everywhere and no service is configured.
 *
 * @module apps/api/services/credential-service
 */

import type { CredentialServiceVerificationBase } from '@aggregator-dpg/profile-verification/interface';
import { createCredentialService } from '@aggregator-dpg/profile-verification/config';
import { config } from '../config.js';

let service: CredentialServiceVerificationBase | null = null;

/**
 * Builds the credential service from config.
 *
 * @param verificationOn - Whether any domain has verification enabled.
 * @throws ConfigError when verification is on and the service is not configured.
 */
export function initCredentialService(verificationOn: boolean): void {
  const built = createCredentialService(config, verificationOn);
  if (!built.success) throw built.error;
  service = built.value;
}

/** Returns the credential service, or `null` when none is configured. */
export function getCredentialService(): CredentialServiceVerificationBase | null {
  return service;
}

/** Test helper; injects a fake, or null to disable. */
export function _setCredentialService(s: CredentialServiceVerificationBase | null): void {
  service = s;
}
