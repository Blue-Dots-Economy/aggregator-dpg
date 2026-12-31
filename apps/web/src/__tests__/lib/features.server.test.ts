import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

// The logger writes through a transport worker that can exit under the dev
// server; a throwing `warn` must not escape the fail-safe path.
const warn = vi.fn();
vi.mock('@/lib/logger', () => ({ logger: { warn: (...a: unknown[]) => warn(...a) } }));

import {
  getAggregatorFeatures,
  customRolesEnabled,
  exchangeEnabled,
  ownerSelfAddMode,
} from '@/lib/features.server';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });

describe('features.server', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.API_BASE_URL = 'http://api.internal:4000';
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete process.env.API_BASE_URL;
  });

  it('reports custom roles on when the api flag is true', async () => {
    // A fresh Response per call: a body can be read once.
    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () =>
        json({ features: { custom_roles: true } }),
      ) as unknown as typeof fetch;
    await expect(customRolesEnabled()).resolves.toBe(true);
    await expect(getAggregatorFeatures()).resolves.toEqual({
      custom_roles: true,
      owner_self_add: 'owner',
      invite_role_label: null,
      exchange: false,
    });
  });

  it('reports the Exchange pages on only when the api flag is true', async () => {
    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () =>
        json({ features: { exchange: true } }),
      ) as unknown as typeof fetch;
    await expect(exchangeEnabled()).resolves.toBe(true);
    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () => json({ features: {} })) as unknown as typeof fetch;
    await expect(exchangeEnabled()).resolves.toBe(false);
  });

  it("reads the instance's role name for an invited organisation", async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        json({ features: { custom_roles: false }, organisation: { invite_role_label: 'Lead' } }),
      ) as unknown as typeof fetch;
    await expect(getAggregatorFeatures()).resolves.toEqual({
      custom_roles: false,
      owner_self_add: 'owner',
      invite_role_label: 'Lead',
      exchange: false,
    });
  });

  it('reads how owners join their team', async () => {
    globalThis.fetch = vi
      .fn()
      .mockImplementation(async () =>
        json({ features: { custom_roles: false, owner_self_add: 'auto' } }),
      ) as unknown as typeof fetch;
    await expect(ownerSelfAddMode()).resolves.toBe('auto');
  });

  it('reads an unknown owner_self_add value as owner, keeping the other flags', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        json({ features: { custom_roles: true, owner_self_add: 'later' } }),
      ) as unknown as typeof fetch;
    await expect(getAggregatorFeatures()).resolves.toMatchObject({
      custom_roles: true,
      owner_self_add: 'owner',
    });
  });

  it('reports custom roles off when the api flag is false', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(json({ features: { custom_roles: false } })) as unknown as typeof fetch;
    await expect(customRolesEnabled()).resolves.toBe(false);
  });

  it('fails safe to off when the features block is absent', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(json({ brand: { short_name: 'Blue Dots' } })) as unknown as typeof fetch;
    await expect(customRolesEnabled()).resolves.toBe(false);
  });

  it.each([
    ['the string "true"', { features: { custom_roles: 'true' } }],
    ['features as a list', { features: ['custom_roles'] }],
    ['a null body', null],
  ])('reports off and logs a failure when the body has %s', async (_label, body) => {
    warn.mockClear();
    globalThis.fetch = vi.fn().mockResolvedValue(json(body)) as unknown as typeof fetch;
    await expect(getAggregatorFeatures()).resolves.toEqual({
      custom_roles: false,
      owner_self_add: 'owner',
      invite_role_label: null,
      exchange: false,
    });
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        operation: 'features.getAggregatorFeatures',
        status: 'failure',
        error: 'unexpected response shape',
      }),
    );
  });

  it('fails safe to off on a non-2xx response', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response('nope', { status: 503 })) as unknown as typeof fetch;
    await expect(customRolesEnabled()).resolves.toBe(false);
  });

  it('fails safe to off when the fetch throws', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await expect(customRolesEnabled()).resolves.toBe(false);
  });

  it('still fails safe when the logger itself throws on the error path', async () => {
    warn.mockImplementation(() => {
      throw new Error('the worker has exited');
    });
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    await expect(getAggregatorFeatures()).resolves.toEqual({
      custom_roles: false,
      owner_self_add: 'owner',
      invite_role_label: null,
      exchange: false,
    });
    warn.mockReset();
  });

  it('still fails safe when the logger throws on a non-2xx response', async () => {
    warn.mockImplementation(() => {
      throw new Error('the worker has exited');
    });
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response('nope', { status: 503 })) as unknown as typeof fetch;
    await expect(getAggregatorFeatures()).resolves.toEqual({
      custom_roles: false,
      owner_self_add: 'owner',
      invite_role_label: null,
      exchange: false,
    });
    warn.mockReset();
  });
});
