// The factory reads `config` and `process.env` when it first builds the client, and `config`
// is parsed once per module load. Each test sets the env, resets the module graph, and imports
// the factory again.

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const KEYS = [
  'EXCHANGE_ADAPTER_URL',
  'EXCHANGE_ADAPTER_TIMEOUT_MS',
  'EXCHANGE_ADAPTER_RETRIES',
  'EXCHANGE_ADAPTER_BACKOFF_MS',
  'SIGNALSTACK_CLIENT_ID',
  'SIGNALSTACK_CLIENT_SECRET',
  'SIGNALSTACK_KEYCLOAK_REALM',
  'KEYCLOAK_URL',
  'KEYCLOAK_REALM',
] as const;

const saved: Record<string, string | undefined> = {};

async function load(env: Partial<Record<(typeof KEYS)[number], string>>) {
  for (const k of KEYS) delete process.env[k];
  Object.assign(process.env, env);
  vi.resetModules();
  return import('./exchange-adapter.js');
}

const CONFIGURED = {
  EXCHANGE_ADAPTER_URL: 'http://adapter.internal:8081',
  SIGNALSTACK_CLIENT_ID: 'aggregator-dpg',
  SIGNALSTACK_CLIENT_SECRET: 'secret',
  KEYCLOAK_URL: 'http://kc.local',
  KEYCLOAK_REALM: 'bluedots',
} as const;

describe('getExchangeAdapterClient', () => {
  beforeEach(() => {
    for (const k of KEYS) saved[k] = process.env[k];
  });

  afterEach(() => {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
    vi.resetModules();
  });

  it('is null when EXCHANGE_ADAPTER_URL is unset', async () => {
    const { getExchangeAdapterClient } = await load({});
    expect(getExchangeAdapterClient()).toBeNull();
  });

  it('is null when the URL is blank', async () => {
    const { getExchangeAdapterClient } = await load({ EXCHANGE_ADAPTER_URL: '' });
    expect(getExchangeAdapterClient()).toBeNull();
  });

  it.each([
    'SIGNALSTACK_CLIENT_ID',
    'SIGNALSTACK_CLIENT_SECRET',
    'KEYCLOAK_URL',
    'KEYCLOAK_REALM',
  ] as const)('is null when %s is missing', async (missing) => {
    const env: Record<string, string> = { ...CONFIGURED };
    delete env[missing];
    const { getExchangeAdapterClient } = await load(env);
    expect(getExchangeAdapterClient()).toBeNull();
  });

  it('builds an HTTP client when the URL and the client credentials are set, once', async () => {
    const { getExchangeAdapterClient } = await load(CONFIGURED);
    const { HttpExchangeAdapterClient } =
      await import('@aggregator-dpg/exchange-adapter-client/http');
    const client = getExchangeAdapterClient();
    expect(client).toBeInstanceOf(HttpExchangeAdapterClient);
    expect(getExchangeAdapterClient()).toBe(client);
  });

  it('takes the realm from SIGNALSTACK_KEYCLOAK_REALM when KEYCLOAK_REALM is unset', async () => {
    const env: Record<string, string> = { ...CONFIGURED, SIGNALSTACK_KEYCLOAK_REALM: 'signals' };
    delete env.KEYCLOAK_REALM;
    const { getExchangeAdapterClient } = await load(env);
    expect(getExchangeAdapterClient()).not.toBeNull();
  });

  it('lets a test inject a client, null, or reset to the settings', async () => {
    const { getExchangeAdapterClient, _setExchangeAdapterClient } = await load({});
    const { ExchangeAdapterClientFake } =
      await import('@aggregator-dpg/exchange-adapter-client/testing');
    const fake = new ExchangeAdapterClientFake();
    _setExchangeAdapterClient(fake);
    expect(getExchangeAdapterClient()).toBe(fake);
    _setExchangeAdapterClient(null);
    expect(getExchangeAdapterClient()).toBeNull();
    _setExchangeAdapterClient(undefined);
    expect(getExchangeAdapterClient()).toBeNull();
  });
});

describe('Exchange Adapter settings in the api config', () => {
  afterEach(() => {
    for (const k of KEYS) delete process.env[k];
    vi.resetModules();
  });

  it('defaults the tuning values', async () => {
    await load({});
    const { config } = await import('../config.js');
    expect(config.EXCHANGE_ADAPTER_URL).toBeUndefined();
    expect(config.EXCHANGE_ADAPTER_TIMEOUT_MS).toBe(30000);
    expect(config.EXCHANGE_ADAPTER_RETRIES).toBe(1);
    expect(config.EXCHANGE_ADAPTER_BACKOFF_MS).toBe(200);
  });

  it('reads the settings from the environment', async () => {
    await load({
      EXCHANGE_ADAPTER_URL: 'http://adapter.internal:8081',
      EXCHANGE_ADAPTER_TIMEOUT_MS: '1500',
      EXCHANGE_ADAPTER_RETRIES: '2',
      EXCHANGE_ADAPTER_BACKOFF_MS: '10',
    });
    const { config } = await import('../config.js');
    expect(config).toMatchObject({
      EXCHANGE_ADAPTER_URL: 'http://adapter.internal:8081',
      EXCHANGE_ADAPTER_TIMEOUT_MS: 1500,
      EXCHANGE_ADAPTER_RETRIES: 2,
      EXCHANGE_ADAPTER_BACKOFF_MS: 10,
    });
  });
});
