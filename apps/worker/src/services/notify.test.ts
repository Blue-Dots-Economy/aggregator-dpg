/**
 * Unit tests for the worker's notification-service boot check.
 *
 * @module @aggregator-dpg/worker
 */
import { describe, expect, it } from 'vitest';
import { NotifyNotConfiguredError } from '@aggregator-dpg/notification-client';
import { config } from '../config.js';
import { parseWorkerRoles } from '../worker-roles.js';
import {
  assertEmailTransportConfig,
  getNotifyChannel,
  type EmailTransportConfig,
} from './notify.js';

/** A boot log that discards the warning. */
const silent = { warn: () => undefined };

/** A boot log that keeps what it is given. */
function capturingLog() {
  const entries: Array<{ obj: object; msg: string }> = [];
  return { log: { warn: (obj: object, msg: string) => entries.push({ obj, msg }) }, entries };
}

const nsConfig: EmailTransportConfig = {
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

/** The `code` of the error `fn` throws. */
function thrownCode(fn: () => void): unknown {
  try {
    fn();
  } catch (e) {
    return (e as { code?: unknown }).code;
  }
  return undefined;
}

describe('assertEmailTransportConfig', () => {
  it('accepts a complete setup', () => {
    expect(() => assertEmailTransportConfig(nsConfig, allRoles, silent)).not.toThrow();
  });

  it('checks nothing when this process does not run the campaign role', () => {
    const captured = capturingLog();
    expect(() =>
      assertEmailTransportConfig(
        incomplete,
        parseWorkerRoles('file,row,finalise,cron'),
        captured.log,
      ),
    ).not.toThrow();
    expect(captured.entries).toEqual([]);
  });

  it('refuses to boot the campaign role without the notification-service settings, naming them and no value', () => {
    const captured = capturingLog();
    const check = () =>
      assertEmailTransportConfig(
        { ...incomplete, NOTIFY_CLIENT_SECRET: '', KEYCLOAK_URL: 'http://kc.local' },
        parseWorkerRoles('campaign'),
        captured.log,
      );
    expect(check).toThrow(
      /NOTIFICATION_SERVICE_ENDPOINT, NOTIFY_CLIENT_SECRET, KEYCLOAK_REALM not set\. Set them, or set EMAIL_DISABLED=true/,
    );
    expect(thrownCode(check)).toBe('NOTIFY_CONFIG_MISSING');
    expect(captured.entries).toEqual([]);
  });

  it('boots the campaign role with EMAIL_DISABLED and no notification-service settings, warning once and naming no value', () => {
    const captured = capturingLog();
    expect(() =>
      assertEmailTransportConfig(
        {
          ...incomplete,
          NOTIFY_CLIENT_SECRET: '',
          KEYCLOAK_URL: 'http://kc.local',
          CAMPAIGN_EXPORT_RECIPIENT: 'network_admin',
          EXPORT_NETWORK_ADMIN_EMAIL: 'not-an-address',
          EMAIL_DISABLED: true,
        },
        parseWorkerRoles('campaign'),
        captured.log,
      ),
    ).not.toThrow();
    expect(captured.entries).toEqual([
      {
        obj: {
          operation: 'config.checkEmailTransport',
          status: 'skipped',
          missing: ['NOTIFICATION_SERVICE_ENDPOINT', 'NOTIFY_CLIENT_SECRET', 'KEYCLOAK_REALM'],
        },
        msg: 'email disabled: EMAIL_DISABLED is true',
      },
    ]);
    expect(JSON.stringify(captured.entries)).not.toContain('not-an-address');
  });

  it.each([
    ['a complete setup', {}],
    ['only the endpoint', { NOTIFY_CLIENT_SECRET: undefined }],
    ['only the secret', { NOTIFICATION_SERVICE_ENDPOINT: undefined }],
  ])('refuses EMAIL_DISABLED together with %s, naming no value', (_case, over) => {
    const captured = capturingLog();
    const check = () =>
      assertEmailTransportConfig(
        { ...nsConfig, ...over, EMAIL_DISABLED: true },
        parseWorkerRoles('campaign'),
        captured.log,
      );
    expect(check).toThrow(/EMAIL_DISABLED is true but a notification-service setting is set/);
    expect(thrownCode(check)).toBe('NOTIFY_CONFIG_CONFLICT');
    expect(check).not.toThrow(/not-a-real-secret|notification-service\.local/);
    expect(captured.entries).toEqual([]);
  });

  it.each([
    [
      'the secret without the endpoint',
      { NOTIFICATION_SERVICE_ENDPOINT: undefined },
      /NOTIFICATION_SERVICE_ENDPOINT not set/,
    ],
    [
      'the endpoint without the secret',
      { NOTIFY_CLIENT_SECRET: '' },
      /NOTIFY_CLIENT_SECRET not set/,
    ],
    [
      'no Keycloak settings',
      { KEYCLOAK_URL: undefined, KEYCLOAK_REALM: '' },
      /KEYCLOAK_URL, KEYCLOAK_REALM not set/,
    ],
  ])('refuses to boot the campaign role with %s, naming no value', (_case, over, msg) => {
    const captured = capturingLog();
    const check = () =>
      assertEmailTransportConfig(
        { ...nsConfig, ...over },
        parseWorkerRoles('campaign'),
        captured.log,
      );
    expect(check).toThrow(msg);
    expect(check).not.toThrow(/not-a-real-secret|notification-service\.local/);
    expect(captured.entries).toEqual([]);
  });

  it('ignores a partial setup when this process does not run the campaign role', () => {
    expect(() =>
      assertEmailTransportConfig(
        { ...nsConfig, NOTIFY_CLIENT_SECRET: undefined },
        parseWorkerRoles('file,row,finalise,cron'),
        silent,
      ),
    ).not.toThrow();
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
      expect(() => assertEmailTransportConfig(c, allRoles, silent)).toThrow(
        'EXPORT_NETWORK_ADMIN_EMAIL is not a valid address',
      );
      expect(() => assertEmailTransportConfig(c, allRoles, silent)).not.toThrow(/not-an-address/);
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
        silent,
      ),
    ).not.toThrow();
    expect(() =>
      assertEmailTransportConfig(
        { ...nsConfig, EXPORT_NETWORK_ADMIN_EMAIL: 'bad' },
        allRoles,
        silent,
      ),
    ).not.toThrow();
  });
});

describe('getNotifyChannel', () => {
  it('refuses every send as not configured, with no network call, when the settings are unset', async () => {
    expect(config.NOTIFICATION_SERVICE_ENDPOINT).toBeUndefined();
    const sent = await getNotifyChannel().client.send({
      event_type: 'aggregator.export.ready',
      to: { email: 'admin@network.example' },
      variables: {},
    });
    expect(sent.success ? null : sent.error).toBeInstanceOf(NotifyNotConfiguredError);
  });
});
