/**
 * Route tests for `GET /v1/opa/bundles/signals.tar.gz` (`@aggregator-dpg/api`).
 *
 * @module apps/api/routes/opa-bundles.test
 */
process.env.SIGNALSTACK_BASE_URL = 'http://signals.local';
process.env.SIGNALSTACK_ADMIN_KEY = 'k';
process.env.SIGNALSTACK_ACTING_ORG_ID = 'svc';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import { _setNetworkConfig } from '../services/network-config.js';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import { _setRbacRuntime } from '../services/authz/runtime.js';
import { testRbacRuntime } from '../services/authz/testing.js';
import {
  _setOrganisationStore,
  OrganisationStoreFake,
  buildOrganisation,
} from '../services/organisation-store/index.js';
import { _resetSignalsBundleCache } from '../services/signals-bundle/index.js';
import { readTarGz } from '../services/signals-bundle/__tests__/tar-reader.js';
import { logger } from '../logger.js';

const URL_PATH = '/v1/opa/bundles/signals.tar.gz';

describe('GET /v1/opa/bundles/signals.tar.gz', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    _resetSignalsBundleCache();
    _setNetworkConfig(buildBlueDotConfig());
    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'aggregator';
    const store = new OrganisationStoreFake();
    store.seedRoot(buildOrganisation({ id: 'root', parentId: null, depth: 0 }));
    store.seed([buildOrganisation({ id: 'org-a', parentId: 'root', depth: 1 })]);
    _setOrganisationStore(store);
    _setRbacRuntime({ ...(await testRbacRuntime('enforce')), catalogueRevision: 'rev-1' });
    _setAccessTokenVerifier(async (token) => {
      switch (token) {
        case 'signals':
          return {
            sub: 'sa-signals',
            azp: 'signals-api',
            preferred_username: 'service-account-signals-api',
          };
        case 'signals-user':
          return { sub: 'human', azp: 'signals-api', preferred_username: 'someone@example.org' };
        case 'no-azp':
          return { sub: 'sa-x', preferred_username: 'service-account-signals-api' };
        case 'bff':
          return {
            sub: 'sa-bff',
            azp: 'aggregator-bff',
            preferred_username: 'service-account-aggregator-bff',
          };
        default:
          throw new Error('invalid token');
      }
    });
    app = await buildApp();
  });

  afterEach(async () => {
    await app?.close();
    _setAccessTokenVerifier(null);
    _setNetworkConfig(null);
    _setRbacRuntime(null);
    _setOrganisationStore(null);
    _resetSignalsBundleCache();
    vi.restoreAllMocks();
  });

  function get(token?: string, headers: Record<string, string> = {}) {
    return app.inject({
      method: 'GET',
      url: URL_PATH,
      headers: { ...headers, ...(token ? { authorization: `Bearer ${token}` } : {}) },
    });
  }

  it('serves the bundle with an ETag to the signals-api service account', async () => {
    const res = await get('signals');
    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toBe('application/gzip');
    expect(res.headers['etag']).toMatch(/^"[0-9a-f]{64}"$/);
    expect(res.headers['cache-control']).toBe('no-cache');
    const paths = readTarGz(res.rawPayload).map((e) => e.path);
    expect(paths).toEqual(['.manifest', 'data.json', 'rbac/rbac.rego', 'signals/decision.rego']);
  });

  it('answers 304 with no body for a matching If-None-Match', async () => {
    const first = await get('signals');
    const etag = String(first.headers['etag']);
    const res = await get('signals', { 'if-none-match': etag });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
    expect(res.headers['etag']).toBe(etag);
  });

  it('answers 304 when the matching tag is one of several', async () => {
    const etag = String((await get('signals')).headers['etag']);
    const res = await get('signals', { 'if-none-match': `"other", ${etag}` });
    expect(res.statusCode).toBe(304);
  });

  it('answers 304 for If-None-Match *', async () => {
    const res = await get('signals', { 'if-none-match': '*' });
    expect(res.statusCode).toBe(304);
    expect(res.rawPayload.length).toBe(0);
  });

  it('answers 304 for a weak form of the current ETag', async () => {
    const etag = String((await get('signals')).headers['etag']);
    const res = await get('signals', { 'if-none-match': `W/${etag}` });
    expect(res.statusCode).toBe(304);
  });

  it('serves the bundle again for a stale If-None-Match', async () => {
    const res = await get('signals', { 'if-none-match': '"stale"' });
    expect(res.statusCode).toBe(200);
    expect(res.rawPayload.length).toBeGreaterThan(0);
  });

  it('refuses a request with no token with 401', async () => {
    const res = await get();
    expect(res.statusCode).toBe(401);
  });

  it('refuses an invalid token with 401', async () => {
    const res = await get('garbage');
    expect(res.statusCode).toBe(401);
  });

  it('refuses another client with 403', async () => {
    const warn = vi.spyOn(logger, 'warn');
    const res = await get('bff');
    expect(res.statusCode).toBe(403);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ operation: 'signalsBundle.serve', status: 'failure' }),
      expect.any(String),
    );
  });

  it('refuses a token with no azp with 403', async () => {
    const res = await get('no-azp');
    expect(res.statusCode).toBe(403);
  });

  it('refuses a user token from the allowed client with 403', async () => {
    const res = await get('signals-user');
    expect(res.statusCode).toBe(403);
  });

  it('answers 404 for another bundle name', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/opa/bundles/other.tar.gz',
      headers: { authorization: 'Bearer signals' },
    });
    expect(res.statusCode).toBe(404);
  });

  it('answers 503 when RBAC is off', async () => {
    _setRbacRuntime(null);
    const res = await get('signals');
    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('SIGNALS_BUNDLE_UNAVAILABLE');
  });
});
