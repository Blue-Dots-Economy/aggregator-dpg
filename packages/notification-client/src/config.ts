/**
 * notification-service settings shared by the API and worker, and the client
 * built from them. Each process spreads {@link notifyConfigFields} into its own
 * `ConfigSchema`, so the two read the same keys. In the notification-client package.
 */

import { z } from 'zod';
import { ConfigError } from '@aggregator-dpg/shared-primitives/errors';
import { KeycloakClientCredentialsTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { DEFAULT_NOTIFY_TIMEOUT_MS, NotificationClient } from './client.js';
import { DEFAULT_SEND_BUDGET_MS } from './send-notification.js';

export const notifyConfigFields = {
  /**
   * `mailer`: the process renders its emails and sends them through `@aggregator-dpg/mailer`.
   * `ns`: it sends each email as an event to notification-service.
   */
  EMAIL_TRANSPORT: z.enum(['mailer', 'ns']).default('mailer'),
  /**
   * notification-service base URL. With `NOTIFY_CLIENT_SECRET` also unset, the
   * process sends no email, which it allows only with `EMAIL_DISABLED`; see
   * {@link notifySettingsState}. An empty value counts as unset.
   */
  NOTIFICATION_SERVICE_ENDPOINT: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.url().optional(),
  ),
  /** Keycloak client whose token is sent to notification-service. */
  NOTIFY_CLIENT_ID: z.string().min(1).default('aggregator-notify'),
  /**
   * Secret of `NOTIFY_CLIENT_ID`. With `NOTIFICATION_SERVICE_ENDPOINT` also
   * unset, the process sends no email, which it allows only with
   * `EMAIL_DISABLED`; see {@link notifySettingsState}. An empty value counts as unset.
   */
  NOTIFY_CLIENT_SECRET: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  /** Timeout of each token or send request to notification-service. */
  NOTIFY_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_NOTIFY_TIMEOUT_MS),
  /** Overall time limit of one email send, retries included. */
  NOTIFY_SEND_BUDGET_MS: z.coerce.number().int().positive().default(DEFAULT_SEND_BUDGET_MS),
  /**
   * `true` runs the process with no email: allowed only when neither
   * notification-service setting is set. Without it, a process missing those
   * settings refuses to boot, so a deployment cannot go live unable to send
   * invites. For local stacks that run without notification-service.
   */
  EMAIL_DISABLED: z
    .enum(['true', 'false'])
    .default('false')
    .transform((v) => v === 'true'),
} as const;

export type NotifyConfig = z.infer<z.ZodObject<typeof notifyConfigFields>>;

/** The Keycloak realm the `NOTIFY_CLIENT_ID` token comes from. */
export interface NotifyKeycloakSettings {
  KEYCLOAK_URL?: string | undefined;
  KEYCLOAK_REALM?: string | undefined;
}

/** The settings a send through notification-service needs, in the order they are reported. */
const NOTIFY_SETTING_NAMES = [
  'NOTIFICATION_SERVICE_ENDPOINT',
  'NOTIFY_CLIENT_SECRET',
  'KEYCLOAK_URL',
  'KEYCLOAK_REALM',
] as const;

/** A setting a send through notification-service needs. */
export type NotifySettingName = (typeof NOTIFY_SETTING_NAMES)[number];

/** The settings of a process that sends through notification-service. */
export interface NotifyConnectionSettings {
  endpoint: string;
  clientSecret: string;
  keycloakUrl: string;
  keycloakRealm: string;
}

/**
 * Whether a process sends email. `configured`: every setting is set.
 * `disabled`: neither notification-service setting is set, so the process
 * sends no email. `incomplete`: some are set and `missing` are not, which is a
 * configuration mistake. `missing` names settings, never values.
 */
export type NotifySettingsState =
  | { state: 'configured'; settings: NotifyConnectionSettings }
  | { state: 'disabled'; missing: NotifySettingName[] }
  | { state: 'incomplete'; missing: NotifySettingName[] };

/** A setting counts as set when it is present and not empty. */
function isSet(value: string | undefined): value is string {
  return value !== undefined && value !== '';
}

/**
 * Decides from config whether the process sends email through
 * notification-service. The Keycloak settings are needed only once a
 * notification-service setting is set, because the process reads them for
 * other purposes too.
 */
export function notifySettingsState(c: NotifyConfig & NotifyKeycloakSettings): NotifySettingsState {
  const values: Record<NotifySettingName, string | undefined> = {
    NOTIFICATION_SERVICE_ENDPOINT: c.NOTIFICATION_SERVICE_ENDPOINT,
    NOTIFY_CLIENT_SECRET: c.NOTIFY_CLIENT_SECRET,
    KEYCLOAK_URL: c.KEYCLOAK_URL,
    KEYCLOAK_REALM: c.KEYCLOAK_REALM,
  };
  const { NOTIFICATION_SERVICE_ENDPOINT: endpoint, NOTIFY_CLIENT_SECRET: clientSecret } = values;
  const { KEYCLOAK_URL: keycloakUrl, KEYCLOAK_REALM: keycloakRealm } = values;
  if (isSet(endpoint) && isSet(clientSecret) && isSet(keycloakUrl) && isSet(keycloakRealm)) {
    return {
      state: 'configured',
      settings: { endpoint, clientSecret, keycloakUrl, keycloakRealm },
    };
  }
  const missing = NOTIFY_SETTING_NAMES.filter((name) => !isSet(values[name]));
  return isSet(endpoint) || isSet(clientSecret)
    ? { state: 'incomplete', missing }
    : { state: 'disabled', missing };
}

/** Where the boot check reports that email is disabled. */
export interface NotifyBootLog {
  warn(obj: object, msg: string): void;
}

/**
 * Checks a process's notification-service settings at boot, the part the API
 * and the worker share. Without the settings the process refuses to boot
 * unless `EMAIL_DISABLED` is set, because there is no other way to send.
 * `EMAIL_DISABLED` with a notification-service setting set, or only some of
 * the settings, also refuses to boot.
 *
 * @param log - Receives the warning that email is disabled. It names settings, never values.
 * @returns `configured` when every setting is set, `disabled` when email is explicitly off.
 * @throws {ConfigError} Naming the missing or conflicting settings, never a value.
 */
export function assertNotifyBootSettings(
  c: NotifyConfig & NotifyKeycloakSettings,
  log: NotifyBootLog,
): 'configured' | 'disabled' {
  const decided = notifySettingsState(c);
  if (c.EMAIL_DISABLED && decided.state !== 'disabled') {
    throw new ConfigError(
      'notification-service email: EMAIL_DISABLED is true but a notification-service setting is set. Unset EMAIL_DISABLED to send email, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET',
      { code: 'NOTIFY_CONFIG_CONFLICT' },
    );
  }
  if (decided.state === 'configured') return 'configured';
  if (decided.state === 'incomplete') {
    throw new ConfigError(
      `notification-service email: ${decided.missing.join(', ')} not set. Set them, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET and set EMAIL_DISABLED=true to run with no email`,
      { code: 'NOTIFY_CONFIG_INCOMPLETE' },
    );
  }
  if (!c.EMAIL_DISABLED) {
    throw new ConfigError(
      `notification-service email: ${decided.missing.join(', ')} not set. Set them, or set EMAIL_DISABLED=true to run with no email`,
      { code: 'NOTIFY_CONFIG_MISSING' },
    );
  }
  log.warn(
    { operation: 'config.checkEmailTransport', status: 'skipped', missing: decided.missing },
    'email disabled: EMAIL_DISABLED is true',
  );
  return 'disabled';
}

/** {@link NotifySettingsState} with the client built when the settings are complete. */
export type NotifyClientState =
  | { state: 'configured'; client: NotificationClient }
  | Exclude<NotifySettingsState, { state: 'configured' }>;

/** Builds the notification-service client from config when its settings are complete. */
export function notificationClientFromConfig(
  c: NotifyConfig & NotifyKeycloakSettings,
): NotifyClientState {
  const decided = notifySettingsState(c);
  if (decided.state !== 'configured') return decided;
  const { endpoint, clientSecret, keycloakUrl, keycloakRealm } = decided.settings;
  return {
    state: 'configured',
    client: new NotificationClient({
      baseUrl: endpoint,
      tokens: new KeycloakClientCredentialsTokenProvider({
        baseUrl: keycloakUrl,
        realm: keycloakRealm,
        clientId: c.NOTIFY_CLIENT_ID,
        clientSecret,
        timeoutMs: c.NOTIFY_TIMEOUT_MS,
      }),
      timeoutMs: c.NOTIFY_TIMEOUT_MS,
    }),
  };
}
