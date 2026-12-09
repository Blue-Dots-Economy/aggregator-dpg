/**
 * Credential-service env fields and factory, in the profile-verification package.
 *
 * Spread into the api and worker `ConfigSchema`s so both read the same settings.
 *
 * @module @aggregator-dpg/profile-verification/config
 */

import { z } from 'zod';
import { ConfigError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

import { CREDENTIAL_SERVICES, type CredentialServiceVerificationBase } from './interface.js';
import { SunbirdRcCredentialService } from './sunbird-rc.js';

/** Credential-service env fields. Required only when verification is on for some domain. */
export const credentialServiceConfigFields = {
  /** The credential service that signs verification records. */
  CREDENTIAL_SERVICE: z.enum(CREDENTIAL_SERVICES).optional(),
  /** Base URL of the Sunbird RC identity service. Reach it only from inside the cluster. */
  SUNBIRD_RC_URL: z.url().optional(),
  /** Host and optional port of Sunbird RC's `WEB_DID_BASE_URL`; every DID is built on it. */
  SUNBIRD_RC_DID_HOST: z
    .string()
    .regex(/^[A-Za-z0-9.-]+(:\d+)?$/, 'must be a host, optionally with :port')
    .optional(),
  /** Per-request timeout for Sunbird RC calls. */
  SUNBIRD_RC_TIMEOUT_MS: z.coerce.number().int().positive().default(5000),
} as const;

/** The parsed credential-service settings. */
export type CredentialServiceConfig = z.infer<z.ZodObject<typeof credentialServiceConfigFields>>;

/**
 * Builds the configured credential service.
 *
 * @param verificationOn - Whether any domain has verification enabled.
 * @returns ok(null) when none is configured and verification is off everywhere.
 */
export function createCredentialService(
  config: CredentialServiceConfig,
  verificationOn: boolean,
): Result<CredentialServiceVerificationBase | null, ConfigError> {
  const { CREDENTIAL_SERVICE, SUNBIRD_RC_URL, SUNBIRD_RC_DID_HOST } = config;
  if (!CREDENTIAL_SERVICE && !verificationOn) return ok(null);
  if (!CREDENTIAL_SERVICE || !SUNBIRD_RC_URL || !SUNBIRD_RC_DID_HOST) {
    return err(
      new ConfigError(
        'CREDENTIAL_SERVICE, SUNBIRD_RC_URL and SUNBIRD_RC_DID_HOST are required when verification is on',
        { code: 'CREDENTIAL_SERVICE_CONFIG_MISSING' },
      ),
    );
  }
  return ok(
    new SunbirdRcCredentialService({
      baseUrl: SUNBIRD_RC_URL,
      didHost: SUNBIRD_RC_DID_HOST,
      timeoutMs: config.SUNBIRD_RC_TIMEOUT_MS,
    }),
  );
}
