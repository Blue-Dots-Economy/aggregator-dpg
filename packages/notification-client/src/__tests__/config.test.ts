import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { NotificationClient } from '../client.js';
import { notificationClientFromConfig, notifyConfigFields } from '../config.js';

const schema = z.object(notifyConfigFields);

describe('notifyConfigFields', () => {
  it('defaults to the mailer with the documented limits', () => {
    expect(schema.parse({})).toEqual({
      EMAIL_TRANSPORT: 'mailer',
      NOTIFY_CLIENT_ID: 'aggregator-notify',
      NOTIFY_TIMEOUT_MS: 5_000,
      NOTIFY_SEND_BUDGET_MS: 15_000,
    });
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

describe('notificationClientFromConfig', () => {
  const complete = {
    ...schema.parse({
      EMAIL_TRANSPORT: 'ns',
      NOTIFICATION_SERVICE_ENDPOINT: 'http://notification-service.local:3000',
      NOTIFY_CLIENT_SECRET: 'not-a-real-secret',
    }),
    KEYCLOAK_URL: 'http://kc.local',
    KEYCLOAK_REALM: 'bluedots',
  };

  it('builds the client from complete settings', () => {
    const built = notificationClientFromConfig(complete);
    expect(built.success && built.value).toBeInstanceOf(NotificationClient);
  });

  it('names every missing setting and never the secret', () => {
    const built = notificationClientFromConfig({
      ...complete,
      NOTIFICATION_SERVICE_ENDPOINT: undefined,
      NOTIFY_CLIENT_SECRET: undefined,
      KEYCLOAK_URL: undefined,
      KEYCLOAK_REALM: undefined,
    });
    expect(built).toEqual({
      success: false,
      error: [
        'NOTIFICATION_SERVICE_ENDPOINT is not set',
        'NOTIFY_CLIENT_SECRET is not set',
        'KEYCLOAK_URL is not set',
        'KEYCLOAK_REALM is not set',
      ],
    });
  });

  it('names only the setting that is missing', () => {
    expect(notificationClientFromConfig({ ...complete, KEYCLOAK_REALM: undefined })).toEqual({
      success: false,
      error: ['KEYCLOAK_REALM is not set'],
    });
  });
});
