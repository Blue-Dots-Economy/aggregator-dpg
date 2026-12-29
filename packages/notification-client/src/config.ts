/**
 * notification-service settings shared by the API and worker, and the client
 * built from them. Each process spreads {@link notifyConfigFields} into its own
 * `ConfigSchema`, so the two read the same keys. In the notification-client package.
 */

import { z } from 'zod';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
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
   * notification-service base URL. Unset, the process sends no email; an empty
   * value counts as unset.
   */
  NOTIFICATION_SERVICE_ENDPOINT: z.preprocess(
    (v) => (v === '' ? undefined : v),
    z.url().optional(),
  ),
  /** Keycloak client whose token is sent to notification-service. */
  NOTIFY_CLIENT_ID: z.string().min(1).default('aggregator-notify'),
  /**
   * Secret of `NOTIFY_CLIENT_ID`. Unset, the process sends no email; an empty
   * value counts as unset.
   */
  NOTIFY_CLIENT_SECRET: z
    .string()
    .optional()
    .transform((v) => v || undefined),
  /** Timeout of each token or send request to notification-service. */
  NOTIFY_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_NOTIFY_TIMEOUT_MS),
  /** Overall time limit of one email send, retries included. */
  NOTIFY_SEND_BUDGET_MS: z.coerce.number().int().positive().default(DEFAULT_SEND_BUDGET_MS),
} as const;

export type NotifyConfig = z.infer<z.ZodObject<typeof notifyConfigFields>>;

/** The Keycloak realm the `NOTIFY_CLIENT_ID` token comes from. */
export interface NotifyKeycloakSettings {
  KEYCLOAK_URL?: string | undefined;
  KEYCLOAK_REALM?: string | undefined;
}

/**
 * Builds the notification-service client from config.
 *
 * @returns The client, or one `<SETTING> is not set` line per missing setting.
 */
export function notificationClientFromConfig(
  c: NotifyConfig & NotifyKeycloakSettings,
): Result<NotificationClient, string[]> {
  const {
    NOTIFICATION_SERVICE_ENDPOINT: endpoint,
    NOTIFY_CLIENT_SECRET: clientSecret,
    KEYCLOAK_URL: keycloakUrl,
    KEYCLOAK_REALM: keycloakRealm,
  } = c;
  if (!endpoint || !clientSecret || !keycloakUrl || !keycloakRealm) {
    return err(
      [
        endpoint ? null : 'NOTIFICATION_SERVICE_ENDPOINT',
        clientSecret ? null : 'NOTIFY_CLIENT_SECRET',
        keycloakUrl ? null : 'KEYCLOAK_URL',
        keycloakRealm ? null : 'KEYCLOAK_REALM',
      ].flatMap((name) => (name ? [`${name} is not set`] : [])),
    );
  }
  return ok(
    new NotificationClient({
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
  );
}
