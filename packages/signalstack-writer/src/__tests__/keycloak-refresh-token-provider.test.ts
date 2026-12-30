/**
 * Unit tests for KeycloakRefreshTokenProvider (a job's coordinator token).
 *
 * Every test stubs `fetchImpl`, so no real network call is made.
 *
 * @module @aggregator-dpg/signalstack-writer
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { KeycloakRefreshTokenProvider, USER_TOKEN_REFUSED } from '../keycloak-token-provider.js';

function grant(body: Record<string, unknown>): Response {
  return {
    ok: true,
    status: 200,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function refused(status: number, body: string): Response {
  return { ok: false, status, text: async () => body } as unknown as Response;
}

const base = {
  baseUrl: 'http://keycloak.test/',
  realm: 'bluedots',
  clientId: 'aggregator-portal',
  clientSecret: 'portal-secret',
  refreshToken: 'offline-1',
};

describe('KeycloakRefreshTokenProvider', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let provider: KeycloakRefreshTokenProvider;

  beforeEach(() => {
    fetchMock = vi.fn();
    provider = new KeycloakRefreshTokenProvider({
      ...base,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
  });

  it('requires every setting', () => {
    for (const key of Object.keys(base) as (keyof typeof base)[]) {
      expect(() => new KeycloakRefreshTokenProvider({ ...base, [key]: '' })).toThrow(key);
    }
  });

  it('posts a refresh_token grant as the portal client', async () => {
    fetchMock.mockResolvedValueOnce(grant({ access_token: 'at-1', expires_in: 300 }));
    const r = await provider.getToken();
    expect(r).toEqual({ success: true, value: 'at-1' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('http://keycloak.test/realms/bluedots/protocol/openid-connect/token');
    const body = new URLSearchParams(String(init.body));
    expect(Object.fromEntries(body)).toEqual({
      grant_type: 'refresh_token',
      client_id: 'aggregator-portal',
      client_secret: 'portal-secret',
      refresh_token: 'offline-1',
    });
  });

  it('caches the access token until near expiry', async () => {
    fetchMock.mockResolvedValue(grant({ access_token: 'at-1', expires_in: 300 }));
    await provider.getToken();
    await provider.getToken();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('uses a rotated refresh token on the next refresh', async () => {
    fetchMock
      .mockResolvedValueOnce(
        grant({ access_token: 'at-1', expires_in: 300, refresh_token: 'offline-2' }),
      )
      .mockResolvedValueOnce(grant({ access_token: 'at-2', expires_in: 300 }));
    await provider.getToken();
    provider.invalidate();
    const r = await provider.getToken();
    expect(r).toEqual({ success: true, value: 'at-2' });
    const second = new URLSearchParams(String(fetchMock.mock.calls[1]![1].body));
    expect(second.get('refresh_token')).toBe('offline-2');
  });

  it('refreshes once for concurrent callers', async () => {
    let release: (r: Response) => void = () => undefined;
    fetchMock.mockReturnValueOnce(new Promise<Response>((res) => (release = res)));
    const a = provider.getToken();
    const b = provider.getToken();
    release(grant({ access_token: 'at-1', expires_in: 300 }));
    expect(await a).toEqual(await b);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('answers USER_TOKEN_REFUSED when Keycloak refuses the refresh token', async () => {
    fetchMock.mockResolvedValueOnce(
      refused(
        400,
        '{"error":"invalid_grant","error_description":"Offline user session not found"}',
      ),
    );
    const r = await provider.getToken();
    expect(r.success).toBe(false);
    if (!r.success) {
      expect(r.error.code).toBe(USER_TOKEN_REFUSED);
      expect(r.error.message).toContain('can no longer act in Signals');
    }
  });

  it('remembers a refusal: later calls fail without asking Keycloak again', async () => {
    fetchMock.mockResolvedValueOnce(refused(400, '{"error":"invalid_grant"}'));
    await provider.getToken();
    provider.invalidate();
    const again = await provider.getToken();
    expect(again.success).toBe(false);
    if (!again.success) expect(again.error.code).toBe(USER_TOKEN_REFUSED);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports a rotated refresh token to onRotate', async () => {
    const onRotate = vi.fn().mockResolvedValue(undefined);
    const rotating = new KeycloakRefreshTokenProvider({
      ...base,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onRotate,
    });
    fetchMock.mockResolvedValueOnce(
      grant({ access_token: 'a1', expires_in: 300, refresh_token: 'offline-2' }),
    );
    await rotating.getToken();
    expect(onRotate).toHaveBeenCalledWith('offline-2');
  });

  it('does not call onRotate when Keycloak returns the same refresh token', async () => {
    const onRotate = vi.fn().mockResolvedValue(undefined);
    const same = new KeycloakRefreshTokenProvider({
      ...base,
      fetchImpl: fetchMock as unknown as typeof fetch,
      onRotate,
    });
    fetchMock.mockResolvedValueOnce(
      grant({ access_token: 'a1', expires_in: 300, refresh_token: 'offline-1' }),
    );
    await same.getToken();
    expect(onRotate).not.toHaveBeenCalled();
  });

  it('answers IDENTITY_PROVIDER_UNAVAILABLE on a 5xx', async () => {
    fetchMock.mockResolvedValueOnce(refused(503, 'down'));
    const r = await provider.getToken();
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.code).toBe('IDENTITY_PROVIDER_UNAVAILABLE');
  });
});
