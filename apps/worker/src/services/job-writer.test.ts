/**
 * Unit tests for the per-job Signals writer: service fallback, coordinator
 * writer from a stored token, caching, and token removal.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InMemoryJobTokenStore } from '@aggregator-dpg/queue/job-token/testing';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';

const serviceWriter = { kind: 'service-writer' };
const getSignalStackWriterMock = vi.fn<() => unknown>(() => serviceWriter);
const providerConfigs: Array<Record<string, unknown>> = [];
const getTokenMock = vi.fn();

vi.mock('./signalstack.js', () => ({ getSignalStackWriter: getSignalStackWriterMock }));
vi.mock('./redis.js', () => ({ getRedis: () => ({}) }));
vi.mock('../config.js', () => ({
  config: {
    SIGNALSTACK_BASE_URL: 'http://signals.test',
    SIGNALSTACK_TIMEOUT_MS: 1000,
    KEYCLOAK_URL: 'http://kc.test',
    KEYCLOAK_REALM: 'bluedots',
    JOB_TOKEN_KEY: Buffer.alloc(32).toString('base64'),
    JOB_TOKEN_CLIENT_SECRET: 'portal-secret',
  },
}));
vi.mock('@aggregator-dpg/signalstack-writer/keycloak-token-provider', () => ({
  KeycloakRefreshTokenProvider: class {
    constructor(cfg: Record<string, unknown>) {
      providerConfigs.push(cfg);
    }
    getToken = getTokenMock;
  },
}));

const { getJobWriter, forgetJobToken, _setJobTokenStore } = await import('./job-writer.js');

const token = { clientId: 'aggregator-portal', subject: 'kc-1', refreshToken: 'offline-1' };

describe('getJobWriter', () => {
  let store: InMemoryJobTokenStore;

  beforeEach(() => {
    store = new InMemoryJobTokenStore();
    _setJobTokenStore(store);
    providerConfigs.length = 0;
    getSignalStackWriterMock.mockReturnValue(serviceWriter);
  });
  afterEach(() => vi.clearAllMocks());

  it('is null when Signals is not configured', async () => {
    getSignalStackWriterMock.mockReturnValue(null);
    expect(await getJobWriter('bu:u:token')).toEqual({ success: true, value: null });
  });

  it('uses the service writer when no token was stored', async () => {
    const r = await getJobWriter('bu:u:token');
    expect(r.success && r.value?.as).toBe('service');
    expect(r.success && r.value?.writer).toBe(serviceWriter);
    expect(r.success && (await r.value!.check()).success).toBe(true);
  });

  it('uses the service writer while the feature is off', async () => {
    _setJobTokenStore(null);
    await store.put('bu:u:token', token, 60);
    const r = await getJobWriter('bu:u:token');
    expect(r.success && r.value?.as).toBe('service');
  });

  it("builds a coordinator writer that refreshes the stored token as the token's client", async () => {
    await store.put('bu:u:token', token, 60);
    const r = await getJobWriter('bu:u:token');
    expect(r.success && r.value?.as).toBe('coordinator');
    expect(providerConfigs[0]).toEqual({
      baseUrl: 'http://kc.test',
      realm: 'bluedots',
      clientId: 'aggregator-portal',
      clientSecret: 'portal-secret',
      refreshToken: 'offline-1',
    });
  });

  it('reuses the coordinator writer for the same job', async () => {
    await store.put('bu:u:token', token, 60);
    const a = await getJobWriter('bu:u:token');
    const b = await getJobWriter('bu:u:token');
    expect(a.success && b.success && a.value === b.value).toBe(true);
    expect(providerConfigs).toHaveLength(1);
  });

  it('evicts the oldest cached writer past the cap', async () => {
    for (let i = 0; i <= 100; i++) await store.put(`bu:${i}:token`, token, 60);
    for (let i = 0; i <= 100; i++) await getJobWriter(`bu:${i}:token`);
    await getJobWriter('bu:0:token');
    expect(providerConfigs).toHaveLength(102);
  });

  it('check() reports a refused token', async () => {
    await store.put('bu:u:token', token, 60);
    const refused = new UpstreamError('refused', { code: 'USER_TOKEN_REFUSED' });
    getTokenMock.mockResolvedValueOnce({ success: false, error: refused });
    const r = await getJobWriter('bu:u:token');
    const checked = r.success ? await r.value!.check() : null;
    expect(checked).toEqual({ success: false, error: refused });
    getTokenMock.mockResolvedValueOnce({ success: true, value: 'at' });
    expect(r.success && (await r.value!.check()).success).toBe(true);
  });

  it('answers the store error when the token cannot be read', async () => {
    const broken = new UpstreamError('x', { code: 'JOB_TOKEN_UNREADABLE' });
    vi.spyOn(store, 'get').mockResolvedValueOnce({ success: false, error: broken });
    expect(await getJobWriter('bu:u:token')).toEqual({ success: false, error: broken });
  });
});

describe('forgetJobToken', () => {
  it('removes the token and the cached writer', async () => {
    const store = new InMemoryJobTokenStore();
    _setJobTokenStore(store);
    providerConfigs.length = 0;
    await store.put('cj:j:token', token, 60);
    await getJobWriter('cj:j:token');
    expect((await forgetJobToken('cj:j:token')).success).toBe(true);
    expect(store.tokens.has('cj:j:token')).toBe(false);
    const again = await getJobWriter('cj:j:token');
    expect(again.success && again.value?.as).toBe('service');
  });

  it('is a no-op while the feature is off', async () => {
    _setJobTokenStore(null);
    expect(await forgetJobToken('cj:j:token')).toEqual({ success: true, value: undefined });
  });
});
