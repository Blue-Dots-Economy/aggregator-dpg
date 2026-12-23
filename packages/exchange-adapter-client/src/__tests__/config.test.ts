import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { exchangeAdapterConfigFields } from '../config.js';

const schema = z.object(exchangeAdapterConfigFields);

describe('exchangeAdapterConfigFields', () => {
  it('defaults the tuning values and leaves the URL unset', () => {
    expect(schema.parse({})).toEqual({
      EXCHANGE_ADAPTER_URL: undefined,
      EXCHANGE_ADAPTER_TIMEOUT_MS: 30000,
      EXCHANGE_ADAPTER_RETRIES: 1,
      EXCHANGE_ADAPTER_BACKOFF_MS: 200,
    });
  });

  it('treats a blank URL as unset', () => {
    expect(schema.parse({ EXCHANGE_ADAPTER_URL: '' }).EXCHANGE_ADAPTER_URL).toBeUndefined();
  });

  it('reads numbers from strings', () => {
    const c = schema.parse({
      EXCHANGE_ADAPTER_URL: 'http://adapter:8081',
      EXCHANGE_ADAPTER_TIMEOUT_MS: '5000',
      EXCHANGE_ADAPTER_RETRIES: '0',
      EXCHANGE_ADAPTER_BACKOFF_MS: '0',
    });
    expect(c).toEqual({
      EXCHANGE_ADAPTER_URL: 'http://adapter:8081',
      EXCHANGE_ADAPTER_TIMEOUT_MS: 5000,
      EXCHANGE_ADAPTER_RETRIES: 0,
      EXCHANGE_ADAPTER_BACKOFF_MS: 0,
    });
  });

  it.each([
    { EXCHANGE_ADAPTER_URL: 'not a url' },
    { EXCHANGE_ADAPTER_TIMEOUT_MS: '0' },
    { EXCHANGE_ADAPTER_RETRIES: '4' },
    { EXCHANGE_ADAPTER_RETRIES: '-1' },
    { EXCHANGE_ADAPTER_BACKOFF_MS: '-5' },
  ])('rejects %j', (env) => {
    expect(schema.safeParse(env).success).toBe(false);
  });
});
