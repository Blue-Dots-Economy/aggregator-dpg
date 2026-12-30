/**
 * notification-service connection for the worker app (`@aggregator-dpg/worker`).
 *
 * The campaign role sends its campaign and export emails through
 * notification-service. With `EMAIL_DISABLED` and none of its settings every
 * send is refused as a configuration problem. {@link assertEmailTransportConfig}
 * checks the settings at boot: it refuses a missing setup unless email is
 * explicitly disabled, and always refuses a partial one; {@link getNotifyChannel}
 * builds the client once.
 *
 * @module @aggregator-dpg/worker
 */

import {
  DisabledNotificationClient,
  NotifyAddressSchema,
} from '@aggregator-dpg/notification-client';
import {
  notificationClientFromConfig,
  type NotifyConfig,
  type NotifyKeycloakSettings,
} from '@aggregator-dpg/notification-client/config';
import { ConfigError } from '@aggregator-dpg/shared-primitives/errors';
import { config, type Config } from '../config.js';
import type { WorkerRole } from '../worker-roles.js';
import type { NotifyChannel } from './campaign-process/index.js';

/** The settings the campaign role's email reads. */
export type EmailTransportConfig = NotifyConfig &
  NotifyKeycloakSettings &
  Pick<Config, 'CAMPAIGN_EXPORT_RECIPIENT' | 'EXPORT_NETWORK_ADMIN_EMAIL'>;

/** Where the boot check reports that email is disabled. */
export interface BootLog {
  warn(obj: object, msg: string): void;
}

/**
 * Checks the email settings at boot of a worker running the `campaign` role.
 * Without the notification-service settings it refuses to boot, unless
 * `EMAIL_DISABLED` is set: then it logs that email is disabled and checks
 * nothing else. `EMAIL_DISABLED` with a notification-service setting set, or
 * only some of the settings, also refuses to boot. With all of them, in
 * `network_admin` mode, it checks that the export recipient is an address
 * notification-service accepts. Does nothing without the `campaign` role.
 *
 * @param log - Receives the warning that email is disabled. It names settings, never values.
 * @throws {ConfigError} Naming the missing or conflicting settings, or for an invalid export recipient (never named).
 */
export function assertEmailTransportConfig(
  c: EmailTransportConfig,
  roles: ReadonlySet<WorkerRole>,
  log: BootLog,
): void {
  if (!roles.has('campaign')) return;
  const client = notificationClientFromConfig(c);
  if (c.EMAIL_DISABLED && client.state !== 'disabled') {
    throw new ConfigError(
      'notification-service email: EMAIL_DISABLED is true but a notification-service setting is set. Unset EMAIL_DISABLED to send email, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET',
      { code: 'NOTIFY_CONFIG_CONFLICT' },
    );
  }
  if (client.state === 'disabled') {
    if (!c.EMAIL_DISABLED) {
      throw new ConfigError(
        `notification-service email: ${client.missing.join(', ')} not set. Set them, or set EMAIL_DISABLED=true to run with no email`,
        { code: 'NOTIFY_CONFIG_MISSING' },
      );
    }
    log.warn(
      { operation: 'config.checkEmailTransport', status: 'skipped', missing: client.missing },
      'email disabled: EMAIL_DISABLED is true',
    );
    return;
  }
  if (client.state === 'incomplete') {
    throw new ConfigError(
      `notification-service email: ${client.missing.join(', ')} not set. Set them, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET and set EMAIL_DISABLED=true to run with no email`,
      { code: 'NOTIFY_CONFIG_INCOMPLETE' },
    );
  }
  if (
    c.CAMPAIGN_EXPORT_RECIPIENT === 'network_admin' &&
    !NotifyAddressSchema.safeParse(c.EXPORT_NETWORK_ADMIN_EMAIL).success
  ) {
    throw new ConfigError(
      'notification-service email: EXPORT_NETWORK_ADMIN_EMAIL is not a valid address',
      { code: 'NOTIFY_CONFIG_INVALID' },
    );
  }
}

let channel: NotifyChannel | undefined;

/**
 * Returns the notification-service client and send time limit, built on first
 * use. Without the settings the client refuses every send.
 */
export function getNotifyChannel(): NotifyChannel {
  if (channel) return channel;
  const client = notificationClientFromConfig(config);
  channel = {
    client: client.state === 'configured' ? client.client : new DisabledNotificationClient(),
    budgetMs: config.NOTIFY_SEND_BUDGET_MS,
  };
  return channel;
}
