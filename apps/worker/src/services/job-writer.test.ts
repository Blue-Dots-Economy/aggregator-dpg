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
vi.mock('../logger.js', () => ({ logger: { warn: vi.fn() } }));
const testConfig = vi.hoisted(() => ({
  SIGNALSTACK_BASE_URL: 'http://signals.test',
  SIGNALSTACK_TIMEOUT_MS: 1000,
  KEYCLOAK_URL: 'http://kc.test',
  KEYCLOAK_REALM: 'bluedots',
  JOB_TOKEN_KEY: Buffer.alloc(32).toString('base64'),
  JOB_TOKEN_CLIENT_SECRET: 'portal-secret',
  JOB_TOKEN_REQUIRED: false,
  BULK_UPLOAD_REDIS_TTL_SECONDS: 3600,
}));
vi.mock('../config.js', () => ({
  config: testConfig,
}));
vi.mock('@aggregator-dpg/signalstack-writer/keycloak-token-provider', () => ({
  KeycloakRefreshTokenProvider: class {
    constructor(cfg: Record<string, unknown>) {
      providerConfigs.push(cfg);
    }
    getToken = getTokenMock;
  },
}));

const { getJobWriter, forgetJobToken, dropCachedJobWriter, _setJobTokenStore, JOB_TOKEN_MISSING } =
  await import('./job-writer.js');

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
    expect(providerConfigs[0]).toMatchObject({
      baseUrl: 'http://kc.test',
      realm: 'bluedots',
      clientId: 'aggregator-portal',
      clientSecret: 'portal-secret',
      refreshToken: 'offline-1',
    });
  });

  it('writes a rotated refresh token back to the store for the upload lifetime', async () => {
    await store.put('bu:u:token', token, 60);
    await getJobWriter('bu:u:token');
    const onRotate = providerConfigs[0]?.onRotate as (t: string) => Promise<void>;
    await onRotate('offline-2');
    expect(store.tokens.get('bu:u:token')?.refreshToken).toBe('offline-2');
    expect(store.ttls.get('bu:u:token')).toBe(3600);
  });

  it('logs, and keeps going, when a rotated token cannot be stored', async () => {
    await store.put('bu:u:token', token, 60);
    await getJobWriter('bu:u:token');
    store.failNextPut(new UpstreamError('down', { code: 'JOB_TOKEN_STORE_UNAVAILABLE' }));
    const onRotate = providerConfigs[0]?.onRotate as (t: string) => Promise<void>;
    await expect(onRotate('offline-2')).resolves.toBeUndefined();
    expect(store.tokens.get('bu:u:token')?.refreshToken).toBe('offline-1');
  });

  it('fails a job with no stored token when JOB_TOKEN_REQUIRED is on', async () => {
    testConfig.JOB_TOKEN_REQUIRED = true;
    try {
      const r = await getJobWriter('bu:u:token');
      expect(r.success).toBe(false);
      if (!r.success) expect(r.error.code).toBe(JOB_TOKEN_MISSING);
    } finally {
      testConfig.JOB_TOKEN_REQUIRED = false;
    }
  });

  it('drops a cached writer after it sits idle', async () => {
    vi.useFakeTimers();
    try {
      await store.put('bu:u:token', token, 60);
      await getJobWriter('bu:u:token');
      vi.advanceTimersByTime(11 * 60 * 1000);
      await getJobWriter('bu:other:token');
      await getJobWriter('bu:u:token');
      expect(providerConfigs).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('reuses the coordinator writer for the same job', async () => {
    await store.put('bu:u:token', token, 60);
    const a = await getJobWriter('bu:u:token');
    const b = await getJobWriter('bu:u:token');
    expect(a.success && b.success && a.value === b.value).toBe(true);
    expect(providerConfigs).toHaveLength(1);
  });

  it('builds a new writer when the stored token changed (upload restarted elsewhere)', async () => {
    await store.put('bu:u:token', token, 60);
    const a = await getJobWriter('bu:u:token');
    await store.put('bu:u:token', { ...token, refreshToken: 'offline-new' }, 60);
    const b = await getJobWriter('bu:u:token');
    expect(a.success && b.success && a.value !== b.value).toBe(true);
    expect(providerConfigs.at(-1)).toMatchObject({ refreshToken: 'offline-new' });
  });

  it('keeps the writer after its own rotation is written back', async () => {
    await store.put('bu:u:token', token, 60);
    const a = await getJobWriter('bu:u:token');
    const onRotate = providerConfigs[0]?.onRotate as (t: string) => Promise<void>;
    await onRotate('offline-2');
    const b = await getJobWriter('bu:u:token');
    expect(a.success && b.success && a.value === b.value).toBe(true);
    expect(providerConfigs).toHaveLength(1);
  });

  it('does not bring back the token of a job that ended', async () => {
    await store.put('bu:u:token', token, 60);
    await getJobWriter('bu:u:token');
    await store.delete('bu:u:token');
    const onRotate = providerConfigs[0]?.onRotate as (t: string) => Promise<void>;
    await onRotate('offline-2');
    expect(store.tokens.has('bu:u:token')).toBe(false);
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

describe('dropCachedJobWriter', () => {
  it('forgets the cached writer but leaves the store alone', async () => {
    const store = new InMemoryJobTokenStore();
    _setJobTokenStore(store);
    providerConfigs.length = 0;
    await store.put('bu:f:token', token, 60);
    await getJobWriter('bu:f:token');
    dropCachedJobWriter('bu:f:token');
    await getJobWriter('bu:f:token');
    expect(providerConfigs).toHaveLength(2);
    expect(store.tokens.has('bu:f:token')).toBe(true);
  });
});

describe('forgetJobToken', () => {
  it('removes the token and the cached writer', async () => {
    const store = new InMemoryJobTokenStore();
    _setJobTokenStore(store);
    providerConfigs.length = 0;
    await store.put('bu:j:token', token, 60);
    await getJobWriter('bu:j:token');
    expect((await forgetJobToken('bu:j:token')).success).toBe(true);
    expect(store.tokens.has('bu:j:token')).toBe(false);
    const again = await getJobWriter('bu:j:token');
    expect(again.success && again.value?.as).toBe('service');
  });

  it('is a no-op while the feature is off', async () => {
    _setJobTokenStore(null);
    expect(await forgetJobToken('bu:j:token')).toEqual({ success: true, value: undefined });
  });
});
