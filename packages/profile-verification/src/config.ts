/**
 * Credential-service env fields and factory, in the profile-verification package.
 *
 * Spread into the api and worker `ConfigSchema`s so both read the same settings.
 *
 * @module @aggregator-dpg/profile-verification/config
 */

import { z } from 'zod';
import { ConfigError, errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

import { CREDENTIAL_SERVICES, type CredentialServiceVerificationBase } from './interface.js';
import { SunbirdRcCredentialService } from './sunbird-rc.js';

/** Treats a blank value as unset, since env templates and Helm render an unset value as `""`. */
function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

/** Credential-service env fields. Required only when verification is on for some domain. */
export const credentialServiceConfigFields = {
  /** The credential service that signs verification records. */
  CREDENTIAL_SERVICE: blankAsUnset(z.enum(CREDENTIAL_SERVICES)),
  /** Base URL of the Sunbird RC identity service. Reach it only from inside the cluster. */
  SUNBIRD_RC_URL: blankAsUnset(z.url()),
  /** Host and optional port of Sunbird RC's `WEB_DID_BASE_URL`; every DID is built on it. */
  SUNBIRD_RC_DID_HOST: blankAsUnset(
    z.string().regex(/^[A-Za-z0-9.-]+(:\d+)?$/, 'must be a host, optionally with :port'),
  ),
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

/** The logging a {@link CredentialServiceHolder} needs; a pino logger satisfies it. */
export interface CredentialServiceLogger {
  error(fields: Record<string, unknown>, message?: string): void;
}

/** A process-wide credential service, built on first use. */
export interface CredentialServiceHolder {
  /**
   * Checks the settings at boot and keeps the service they build.
   *
   * @param readVerificationOn - Reads the network config and says whether any domain has verification on.
   * @throws The read error, after logging it, when the network config cannot be read.
   * @throws ConfigError when the settings are incomplete, or missing while verification is on.
   */
  assertConfig(readVerificationOn: () => Promise<boolean>): Promise<void>;
  /** Returns the service, or `null` when none is configured or the settings are incomplete. */
  get(): CredentialServiceVerificationBase | null;
  /** Test helper; injects a fake, `null` to disable, or `undefined` to build from the settings again. */
  set(service: CredentialServiceVerificationBase | null | undefined): void;
}

/**
 * Creates the process-wide holder an app keeps for its credential service.
 *
 * The service is built from the settings alone, so a failed network-config load never leaves it unset.
 */
export function createCredentialServiceHolder(
  config: CredentialServiceConfig,
  logger: CredentialServiceLogger,
): CredentialServiceHolder {
  let service: CredentialServiceVerificationBase | null | undefined;
  return {
    async assertConfig(readVerificationOn) {
      let verificationOn: boolean;
      try {
        verificationOn = await readVerificationOn();
      } catch (cause) {
        logger.error(
          {
            operation: 'credentialService.bootCheck',
            status: 'failure',
            error: errorMessage(cause),
            error_type: errorType(cause),
          },
          'network config unreadable at boot; refusing to start',
        );
        throw cause;
      }
      const built = createCredentialService(config, verificationOn);
      if (!built.success) throw built.error;
      service ??= built.value;
    },
    get() {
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
    },
    set(next) {
      service = next;
    },
  };
}
