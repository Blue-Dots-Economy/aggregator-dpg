import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotificationClient } from '../client.js';
import {
  notificationClientFromConfig,
  notifyConfigFields,
  notifySettingsState,
} from '../config.js';

const schema = z.object(notifyConfigFields);

describe('notifyConfigFields', () => {
  it('defaults to the mailer with the documented limits', () => {
    expect(schema.parse({})).toEqual({
      EMAIL_TRANSPORT: 'mailer',
      NOTIFY_CLIENT_ID: 'aggregator-notify',
      NOTIFY_TIMEOUT_MS: 5_000,
      NOTIFY_SEND_BUDGET_MS: 15_000,
      EMAIL_DISABLED: false,
    });
  });

  it('reads EMAIL_DISABLED as true only when it says so', () => {
    expect(schema.parse({ EMAIL_DISABLED: 'true' }).EMAIL_DISABLED).toBe(true);
    expect(schema.parse({ EMAIL_DISABLED: 'false' }).EMAIL_DISABLED).toBe(false);
    expect(schema.safeParse({ EMAIL_DISABLED: 'yes' }).success).toBe(false);
  });

  it('treats an empty endpoint or secret as unset', () => {
    const parsed = schema.parse({ NOTIFICATION_SERVICE_ENDPOINT: '', NOTIFY_CLIENT_SECRET: '' });
    expect(parsed.NOTIFICATION_SERVICE_ENDPOINT).toBeUndefined();
    expect(parsed.NOTIFY_CLIENT_SECRET).toBeUndefined();
  });

  it('rejects an unknown transport and a malformed endpoint', () => {
    expect(schema.safeParse({ EMAIL_TRANSPORT: 'smtp' }).success).toBe(false);
    expect(schema.safeParse({ NOTIFICATION_SERVICE_ENDPOINT: 'not a url' }).success).toBe(false);
  });
});

const complete = {
  ...schema.parse({
    EMAIL_TRANSPORT: 'ns',
    NOTIFICATION_SERVICE_ENDPOINT: 'http://notification-service.local:3000',
    NOTIFY_CLIENT_SECRET: 'not-a-real-secret',
  }),
  KEYCLOAK_URL: 'http://kc.local',
  KEYCLOAK_REALM: 'bluedots',
};

describe('notifySettingsState', () => {
  it('is configured with every setting', () => {
    expect(notifySettingsState(complete)).toEqual({
      state: 'configured',
      settings: {
        endpoint: 'http://notification-service.local:3000',
        clientSecret: 'not-a-real-secret',
        keycloakUrl: 'http://kc.local',
        keycloakRealm: 'bluedots',
      },
    });
  });

  it('is disabled with neither notification-service setting, whatever the Keycloak settings', () => {
    const none = {
      ...complete,
      NOTIFICATION_SERVICE_ENDPOINT: undefined,
      NOTIFY_CLIENT_SECRET: undefined,
    };
    expect(notifySettingsState(none)).toEqual({
      state: 'disabled',
      missing: ['NOTIFICATION_SERVICE_ENDPOINT', 'NOTIFY_CLIENT_SECRET'],
    });
    expect(
      notifySettingsState({ ...none, KEYCLOAK_URL: undefined, KEYCLOAK_REALM: undefined }).state,
    ).toBe('disabled');
  });

  it.each([
    ['the endpoint', { NOTIFY_CLIENT_SECRET: undefined }, ['NOTIFY_CLIENT_SECRET']],
    ['the secret', { NOTIFICATION_SERVICE_ENDPOINT: undefined }, ['NOTIFICATION_SERVICE_ENDPOINT']],
    [
      'both notification-service settings',
      { KEYCLOAK_URL: undefined, KEYCLOAK_REALM: undefined },
      ['KEYCLOAK_URL', 'KEYCLOAK_REALM'],
    ],
  ])('is incomplete with only %s set, naming what is missing', (_case, unset, missing) => {
    expect(notifySettingsState({ ...complete, ...unset })).toEqual({
      state: 'incomplete',
      missing,
    });
  });

  it('counts an empty value as unset', () => {
    expect(notifySettingsState({ ...complete, KEYCLOAK_REALM: '' })).toEqual({
      state: 'incomplete',
      missing: ['KEYCLOAK_REALM'],
    });
    expect(
      notifySettingsState({
        ...complete,
        ...schema.parse({ NOTIFICATION_SERVICE_ENDPOINT: '', NOTIFY_CLIENT_SECRET: '' }),
      }).state,
    ).toBe('disabled');
  });

  it('never carries a secret in what it reports missing', () => {
    const decided = notifySettingsState({ ...complete, KEYCLOAK_URL: undefined });
    expect(JSON.stringify(decided)).not.toContain('not-a-real-secret');
  });
});

describe('notificationClientFromConfig', () => {
  it('builds the client from complete settings', () => {
    const built = notificationClientFromConfig(complete);
    expect(built.state === 'configured' && built.client).toBeInstanceOf(NotificationClient);
  });

  it('builds no client when email is disabled', () => {
    expect(
      notificationClientFromConfig({
        ...complete,
        NOTIFICATION_SERVICE_ENDPOINT: undefined,
        NOTIFY_CLIENT_SECRET: undefined,
        KEYCLOAK_URL: undefined,
        KEYCLOAK_REALM: undefined,
      }),
    ).toEqual({
      state: 'disabled',
      missing: [
        'NOTIFICATION_SERVICE_ENDPOINT',
        'NOTIFY_CLIENT_SECRET',
        'KEYCLOAK_URL',
        'KEYCLOAK_REALM',
      ],
    });
  });

  it('builds no client from incomplete settings, naming only what is missing', () => {
    expect(notificationClientFromConfig({ ...complete, KEYCLOAK_REALM: undefined })).toEqual({
      state: 'incomplete',
      missing: ['KEYCLOAK_REALM'],
    });
  });
});
