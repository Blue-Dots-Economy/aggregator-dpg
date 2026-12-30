/**
 * Unit tests for the worker's notification-service boot check.
 *
 * @module @aggregator-dpg/worker
 */
import { describe, expect, it } from 'vitest';
import { parseWorkerRoles } from '../worker-roles.js';
import { assertEmailTransportConfig, type EmailTransportConfig } from './notify.js';

const nsConfig: EmailTransportConfig = {
  EMAIL_TRANSPORT: 'ns',
  NOTIFICATION_SERVICE_ENDPOINT: 'http://notification-service.local:3000',
  NOTIFY_CLIENT_ID: 'aggregator-notify',
  NOTIFY_CLIENT_SECRET: 'not-a-real-secret',
  NOTIFY_TIMEOUT_MS: 5_000,
  NOTIFY_SEND_BUDGET_MS: 15_000,
  EMAIL_DISABLED: false,
  KEYCLOAK_URL: 'http://kc.local',
  KEYCLOAK_REALM: 'bluedots',
  CAMPAIGN_EXPORT_RECIPIENT: 'requester',
};

const incomplete: EmailTransportConfig = {
  ...nsConfig,
  NOTIFICATION_SERVICE_ENDPOINT: undefined,
  NOTIFY_CLIENT_SECRET: undefined,
  KEYCLOAK_URL: undefined,
  KEYCLOAK_REALM: undefined,
};

const allRoles = parseWorkerRoles();

describe('assertEmailTransportConfig', () => {
  it('accepts a complete ns setup', () => {
    expect(() => assertEmailTransportConfig(nsConfig, allRoles)).not.toThrow();
  });

  it('checks nothing with the mailer', () => {
    expect(() =>
      assertEmailTransportConfig({ ...incomplete, EMAIL_TRANSPORT: 'mailer' }, allRoles),
    ).not.toThrow();
  });

  it('checks nothing when this process does not run the campaign role', () => {
    expect(() =>
      assertEmailTransportConfig(incomplete, parseWorkerRoles('file,row,finalise,cron')),
    ).not.toThrow();
    expect(() => assertEmailTransportConfig(incomplete, parseWorkerRoles('campaign'))).toThrow();
  });

  it('names every missing connection setting', () => {
    expect(() => assertEmailTransportConfig(incomplete, allRoles)).toThrow(
      'EMAIL_TRANSPORT=ns: NOTIFICATION_SERVICE_ENDPOINT is not set; NOTIFY_CLIENT_SECRET is not set; KEYCLOAK_URL is not set; KEYCLOAK_REALM is not set',
    );
  });

  it.each([
    ['unset', undefined],
    ['invalid', 'not-an-address'],
  ])(
    'refuses an %s network admin address in network_admin mode, without naming it',
    (_case, address) => {
      const c: EmailTransportConfig = {
        ...nsConfig,
        CAMPAIGN_EXPORT_RECIPIENT: 'network_admin',
        EXPORT_NETWORK_ADMIN_EMAIL: address,
      };
      expect(() => assertEmailTransportConfig(c, allRoles)).toThrow(
        'EXPORT_NETWORK_ADMIN_EMAIL is not a valid address',
      );
      expect(() => assertEmailTransportConfig(c, allRoles)).not.toThrow(/not-an-address/);
    },
  );

  it('accepts a valid network admin address, and ignores it in requester mode', () => {
    expect(() =>
      assertEmailTransportConfig(
        {
          ...nsConfig,
          CAMPAIGN_EXPORT_RECIPIENT: 'network_admin',
          EXPORT_NETWORK_ADMIN_EMAIL: 'admin@network.example',
        },
        allRoles,
      ),
    ).not.toThrow();
    expect(() =>
      assertEmailTransportConfig({ ...nsConfig, EXPORT_NETWORK_ADMIN_EMAIL: 'bad' }, allRoles),
    ).not.toThrow();
  });
});
