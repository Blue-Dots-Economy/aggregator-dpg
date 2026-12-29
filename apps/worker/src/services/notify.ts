/**
 * notification-service connection for the worker app (`@aggregator-dpg/worker`).
 *
 * The campaign role sends its campaign and export emails through
 * notification-service. {@link assertEmailTransportConfig} checks the settings
 * at boot; {@link getNotifyChannel} builds the client once.
 *
 * @module @aggregator-dpg/worker
 */

import { NotifyAddressSchema } from '@aggregator-dpg/notification-client';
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

/**
 * Checks at boot that a worker running the `campaign` role can send: the
 * notification-service settings are set, and in `network_admin` mode the
 * export recipient is an address notification-service accepts. Does nothing
 * without the `campaign` role.
 *
 * @throws {ConfigError} Naming every problem found, never an address.
 */
export function assertEmailTransportConfig(
  c: EmailTransportConfig,
  roles: ReadonlySet<WorkerRole>,
): void {
  if (!roles.has('campaign')) return;
  const client = notificationClientFromConfig(c);
  const problems =
    client.state === 'configured' ? [] : client.missing.map((n) => `${n} is not set`);
  if (
    c.CAMPAIGN_EXPORT_RECIPIENT === 'network_admin' &&
    !NotifyAddressSchema.safeParse(c.EXPORT_NETWORK_ADMIN_EMAIL).success
  ) {
    problems.push('EXPORT_NETWORK_ADMIN_EMAIL is not a valid address');
  }
  if (problems.length > 0) {
    throw new ConfigError(`notification-service email: ${problems.join('; ')}`, {
      code: 'NOTIFY_CONFIG_INVALID',
    });
  }
}

let channel: NotifyChannel | undefined;

/**
 * Returns the notification-service client and send time limit, built on first use.
 *
 * @throws {ConfigError} When a setting {@link assertEmailTransportConfig} checks is missing.
 */
export function getNotifyChannel(): NotifyChannel {
  if (channel) return channel;
  const client = notificationClientFromConfig(config);
  if (client.state !== 'configured') {
    throw new ConfigError(
      `notification-service email: ${client.missing.map((n) => `${n} is not set`).join('; ')}`,
      { code: 'NOTIFY_CONFIG_INVALID' },
    );
  }
  channel = { client: client.client, budgetMs: config.NOTIFY_SEND_BUDGET_MS };
  return channel;
}
