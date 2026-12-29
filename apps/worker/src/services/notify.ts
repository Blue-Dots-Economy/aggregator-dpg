/**
 * notification-service connection for the worker app (`@aggregator-dpg/worker`).
 *
 * The campaign role sends its campaign and export emails through
 * notification-service. Without its settings every send is refused as a
 * configuration problem. {@link assertEmailTransportConfig} checks the
 * settings at boot; {@link getNotifyChannel} builds the client once.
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
 * Without the notification-service settings it logs that email is disabled
 * and checks nothing else. With them, in `network_admin` mode, it checks that
 * the export recipient is an address notification-service accepts. Does
 * nothing without the `campaign` role.
 *
 * @param log - Receives the warning that email is disabled. It names settings, never values.
 * @throws {ConfigError} When the export recipient is not a valid address; never names it.
 */
export function assertEmailTransportConfig(
  c: EmailTransportConfig,
  roles: ReadonlySet<WorkerRole>,
  log: BootLog,
): void {
  if (!roles.has('campaign')) return;
  const client = notificationClientFromConfig(c);
  if (client.state !== 'configured') {
    log.warn(
      {
        operation: 'config.checkEmailTransport',
        status: 'skipped',
        problems: client.missing.map((n) => `${n} is not set`),
      },
      'email disabled: the notification-service settings are not set',
    );
    return;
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
