// Exchange routes /v1/exchange/*: the exchange.operate permission, the actor header,
// error mapping, and the not-configured 404.

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { AuthorizerFake, buildRole } from '@aggregator-dpg/rbac/testing';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import {
  EXCHANGE_ADAPTER_ERROR_CODES as CODES,
  type ExchangeCallContext,
} from '@aggregator-dpg/exchange-adapter-client/interface';
import {
  ExchangeAdapterClientFake,
  buildExchange,
  buildExchangePreview,
  buildHandshakeEvent,
  buildHandshakeRequest,
} from '@aggregator-dpg/exchange-adapter-client/testing';
import { buildApp } from '../app.js';
import { _resetJwks, _setAccessTokenVerifier } from '../services/auth/access-token.js';
import {
  ActorResolverFake,
  _setActorResolver,
  buildAdminActor,
  buildCoordinatorActor,
  buildNetworkAdminActor,
} from '../services/auth/actor/index.js';
import { _setRbacRuntime } from '../services/authz/runtime.js';
import { testRbacRuntime } from '../services/authz/testing.js';
import { _setExchangeAdapterClient } from '../services/exchange-adapter.js';

const AGGREGATOR_ORG = '00000000-0000-4000-8000-0000000000f1';
const PEER = 'exchange-b.example.org';

/** Token → claims the fake verifier returns. */
const TOKENS: Record<string, Record<string, unknown>> = {
  na: { sub: 'sub-na', email: 'na@network.example', preferred_username: 'na-login' },
  na_no_email: { sub: 'sub-na-2', preferred_username: 'na2@network.example' },
  na_bare: { sub: 'sub-na-3' },
  org: { sub: 'sub-org', email: 'org@a.example' },
  ops: { sub: 'sub-ops', email: 'ops@a.example' },
  coord: { sub: 'sub-coord', email: 'coord@a.example' },
};

const auth = (who: keyof typeof TOKENS) => ({ authorization: `Bearer ${who}` });

interface RouteCase {
  name: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  url: string;
  payload?: object;
  status: number;
  /** The client method the route calls. */
  operation: string;
}

/** Every route with a request the fake answers successfully. */
const ROUTES: RouteCase[] = [
  {
    name: 'list exchanges',
    method: 'GET',
    url: '/v1/exchange/exchanges',
    status: 200,
    operation: 'listExchanges',
  },
  {
    name: 'get exchange',
    method: 'GET',
    url: `/v1/exchange/exchanges/${PEER}`,
    status: 200,
    operation: 'getExchange',
  },
  {
    name: 'preview',
    method: 'POST',
    url: '/v1/exchange/exchanges/preview',
    payload: { domain: PEER },
    status: 200,
    operation: 'previewExchange',
  },
  {
    name: 'connect',
    method: 'POST',
    url: '/v1/exchange/exchanges',
    payload: { domain: 'c.example.org', schemaPacks: ['profile_1.0'], mappings: [] },
    status: 201,
    operation: 'connectExchange',
  },
  {
    name: 'suspend',
    method: 'POST',
    url: `/v1/exchange/exchanges/${PEER}/suspend`,
    status: 200,
    operation: 'suspendExchange',
  },
  {
    name: 'resume',
    method: 'POST',
    url: `/v1/exchange/exchanges/${PEER}/resume`,
    status: 200,
    operation: 'resumeExchange',
  },
  {
    name: 'set mappings',
    method: 'PUT',
    url: `/v1/exchange/exchanges/${PEER}/mappings`,
    payload: { mappings: [{ schemaPack: 'profile_1.0', mapTo: 'profile_2.0' }] },
    status: 200,
    operation: 'setMappings',
  },
  {
    name: 'remove',
    method: 'DELETE',
    url: `/v1/exchange/exchanges/${PEER}`,
    status: 200,
    operation: 'removeExchange',
  },
  {
    name: 'list requests',
    method: 'GET',
    url: '/v1/exchange/requests',
    status: 200,
    operation: 'listRequests',
  },
  {
    name: 'approve',
    method: 'POST',
    url: '/v1/exchange/requests/req-seed-1/approve',
    payload: { schemaPacks: [] },
    status: 200,
    operation: 'approveRequest',
  },
  {
    name: 'reject',
    method: 'POST',
    url: '/v1/exchange/requests/req-seed-1/reject',
    status: 200,
    operation: 'rejectRequest',
  },
  {
    name: 'resend',
    method: 'POST',
    url: '/v1/exchange/requests/req-seed-1/resend',
    status: 200,
    operation: 'resendRequest',
  },
  {
    name: 'list events',
    method: 'GET',
    url: '/v1/exchange/events',
    status: 200,
    operation: 'listEvents',
  },
];

describe('exchange routes /v1/exchange', () => {
  let app: FastifyInstance;
  let fake: ExchangeAdapterClientFake;
  let resolver: ActorResolverFake;

  function seedFake(): void {
    fake.seedExchanges([buildExchange({ id: PEER })]);
    fake.seedPreviews([buildExchangePreview({ id: PEER })]);
    fake.seedRequests([buildHandshakeRequest({ requestId: 'req-seed-1', peer: PEER })]);
    fake.seedEvents([buildHandshakeEvent({ exchangeId: PEER })]);
  }

  beforeEach(async () => {
    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'bluedots';
    _setAccessTokenVerifier(async (token) => {
      const claims = TOKENS[token];
      if (!claims) throw new Error('invalid token');
      return { azp: 'aggregator-portal', ...claims };
    });

    resolver = new ActorResolverFake();
    resolver.seed('sub-na', buildNetworkAdminActor());
    resolver.seed('sub-na-2', buildNetworkAdminActor());
    resolver.seed('sub-na-3', buildNetworkAdminActor());
    resolver.seed('sub-org', buildAdminActor());
    resolver.seed(
      'sub-ops',
      buildAdminActor({
        roles: [{ roleKey: 'exchange_ops', orgId: AGGREGATOR_ORG, expiresAt: null }],
      }),
    );
    resolver.seed('sub-coord', buildCoordinatorActor());
    _setActorResolver(resolver);

    fake = new ExchangeAdapterClientFake();
    seedFake();
    _setExchangeAdapterClient(fake);
    _setRbacRuntime(
      await testRbacRuntime('enforce', new AuthorizerFake(), [
        buildRole({
          key: 'exchange_ops',
          accountType: 'admin',
          assignedBy: 'network.administer',
          permissions: ['exchange.operate'],
        }),
      ]),
    );

    app = await buildApp();
  });

  afterEach(async () => {
    await app?.close();
    _setAccessTokenVerifier(null);
    _setActorResolver(null);
    _setExchangeAdapterClient(undefined);
    _setRbacRuntime(null);
  });

  const call = (r: Pick<RouteCase, 'method' | 'url' | 'payload'>, who: keyof typeof TOKENS) =>
    app.inject({
      method: r.method,
      url: r.url,
      headers: auth(who),
      ...(r.payload ? { payload: r.payload } : {}),
    });

  describe('access', () => {
    it.each(ROUTES)('$name: 401 without a token', async (r) => {
      const res = await app.inject({
        method: r.method,
        url: r.url,
        ...(r.payload ? { payload: r.payload } : {}),
      });
      expect(res.statusCode).toBe(401);
      expect(fake.calls).toEqual([]);
    });

    it.each(ROUTES)('$name: 404 for an admin without exchange.operate', async (r) => {
      const res = await call(r, 'org');
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe('NOT_FOUND');
      expect(fake.calls).toEqual([]);
    });

    it.each(ROUTES)('$name: 403 for a coordinator', async (r) => {
      const res = await call(r, 'coord');
      expect(res.statusCode).toBe(403);
      expect(fake.calls).toEqual([]);
    });

    it.each(ROUTES)('$name: 404 when the Adapter is not configured', async (r) => {
      _setExchangeAdapterClient(null);
      const res = await call(r, 'na');
      expect(res.statusCode).toBe(404);
      expect(fake.calls).toEqual([]);
    });

    it('refuses in log mode too, since the permission is checked strictly', async () => {
      _setRbacRuntime(await testRbacRuntime('log'));
      const res = await call(ROUTES[0]!, 'org');
      expect(res.statusCode).toBe(404);
      expect(fake.calls).toEqual([]);
    });

    it('admits a non-network admin who holds the permission through a role', async () => {
      const res = await call(ROUTES[0]!, 'ops');
      expect(res.statusCode).toBe(200);
      expect(fake.calls[0]?.ctx.actor).toBe('ops@a.example');
    });

    it('with access control off, admits the network admin and refuses other admins', async () => {
      _setRbacRuntime(null);
      expect((await call(ROUTES[0]!, 'na')).statusCode).toBe(200);
      expect((await call(ROUTES[0]!, 'org')).statusCode).toBe(404);
      expect(fake.calls).toHaveLength(1);
    });
  });

  describe('network admin', () => {
    it.each(ROUTES)('$name: calls the Adapter with the actor email', async (r) => {
      const res = await call(r, 'na');

      expect(res.statusCode).toBe(r.status);
      expect(fake.calls).toHaveLength(1);
      const { operation, ctx } = fake.calls[0]!;
      expect(operation).toBe(r.operation);
      expect(ctx.actor).toBe('na@network.example');
      expect(ctx.requestId).toEqual(expect.any(String));
    });

    it('forwards the inbound x-request-id', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/exchange/exchanges',
        headers: { ...auth('na'), 'x-request-id': 'trace-123' },
      });
      expect(res.statusCode).toBe(200);
      expect((fake.calls[0]!.ctx as ExchangeCallContext).requestId).toBe('trace-123');
    });

    it('falls back to preferred_username, then to the subject, when the token has no email', async () => {
      await call(ROUTES[0]!, 'na_no_email');
      await call(ROUTES[0]!, 'na_bare');
      expect(fake.calls.map((c) => c.ctx.actor)).toEqual(['na2@network.example', 'sub-na-3']);
    });

    it('returns the Adapter bodies', async () => {
      const list = await call(ROUTES[0]!, 'na');
      expect((list.json() as { id: string }[]).map((e) => e.id)).toEqual([PEER]);
      const connect = await call(ROUTES[3]!, 'na');
      expect(connect.json()).toMatchObject({
        direction: 'outgoing',
        state: 'pending',
        peer: 'c.example.org',
      });
      const approve = await call(ROUTES[9]!, 'na');
      expect(approve.json()).toMatchObject({ state: 'granted', grantedPacks: ['profile_1.0'] });
      const events = await call(ROUTES[12]!, 'na');
      expect((events.json() as { actor: string }[])[0]?.actor).toBeDefined();
    });

    it('records the acting person on the Adapter event', async () => {
      await call(ROUTES[10]!, 'na');
      const events = await fake.listEvents({ actor: 'x' }, { exchangeId: PEER });
      expect(events.success && events.value[0]).toMatchObject({
        action: 'reject',
        actor: 'na@network.example',
      });
    });

    it('passes the request filters', async () => {
      fake.seedRequests([
        buildHandshakeRequest({ requestId: 'out-1', direction: 'outgoing' }),
        buildHandshakeRequest({ requestId: 'done', state: 'granted' }),
      ]);
      const res = await call(
        { method: 'GET', url: '/v1/exchange/requests?direction=incoming&state=pending' },
        'na',
      );
      expect((res.json() as { requestId: string }[]).map((r) => r.requestId)).toEqual([
        'req-seed-1',
      ]);
    });

    it('filters events by exchange', async () => {
      fake.seedEvents([buildHandshakeEvent({ exchangeId: 'other' })]);
      const res = await call(
        { method: 'GET', url: `/v1/exchange/events?exchangeId=${PEER}` },
        'na',
      );
      expect((res.json() as unknown[]).length).toBe(1);
    });
  });

  describe('validation', () => {
    it.each([
      ['preview without a domain', 'POST', '/v1/exchange/exchanges/preview', {}],
      ['connect without packs', 'POST', '/v1/exchange/exchanges', { domain: 'x' }],
      ['approve without a pack list', 'POST', '/v1/exchange/requests/r/approve', {}],
      [
        'mappings with an empty target',
        'PUT',
        `/v1/exchange/exchanges/${PEER}/mappings`,
        {
          mappings: [{ schemaPack: 'a', mapTo: '' }],
        },
      ],
    ] as const)('%s: 400 and no Adapter call', async (_n, method, url, payload) => {
      const res = await call({ method, url, payload }, 'na');
      expect(res.statusCode).toBe(400);
      expect(fake.calls).toEqual([]);
    });

    it('refuses an unknown direction filter', async () => {
      const res = await call(
        { method: 'GET', url: '/v1/exchange/requests?direction=sideways' },
        'na',
      );
      expect(res.statusCode).toBe(400);
    });
  });

  describe('Adapter errors', () => {
    const rejected = (status: number, adapterCode: string, message: string) =>
      new UpstreamError(message, { code: CODES.REJECTED, details: { status, adapterCode } });

    it.each([
      [400, 'INVALID_REQUEST', 'EXCHANGE_BAD_REQUEST'],
      [404, 'NOT_FOUND', 'EXCHANGE_NOT_FOUND'],
      [409, 'CONFLICT', 'EXCHANGE_CONFLICT'],
      [410, 'EXPIRED', 'EXCHANGE_GONE'],
    ])('passes Adapter %i through as %s with its message', async (status, adapterCode, code) => {
      fake.failNext(rejected(status, adapterCode, 'the Adapter says no'));
      const res = await call(ROUTES[0]!, 'na');
      expect(res.statusCode).toBe(status);
      const body = res.json() as { error: { code: string; detail: string } };
      expect(body.error.code).toBe(code);
      expect(body.error.detail).toBe('the Adapter says no');
    });

    it('maps a peer failure to 502 EXCHANGE_PEER_FAILED with the Adapter message', async () => {
      fake.failNext(
        new UpstreamError('descriptor signature invalid', {
          code: CODES.PEER_FAILED,
          details: { status: 502 },
        }),
      );
      const res = await call(ROUTES[2]!, 'na');
      expect(res.statusCode).toBe(502);
      const body = res.json() as { error: { code: string; detail: string } };
      expect(body.error).toMatchObject({
        code: 'EXCHANGE_PEER_FAILED',
        detail: 'descriptor signature invalid',
      });
    });

    it('maps a refused service token to 502 EXCHANGE_ADAPTER_AUTH_FAILED, never 401 or 403', async () => {
      fake.failNext(
        new UpstreamError('refused', { code: CODES.AUTH_FAILED, details: { status: 403 } }),
      );
      const res = await call(ROUTES[0]!, 'na');
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        'EXCHANGE_ADAPTER_AUTH_FAILED',
      );
    });

    it('maps an unreachable Adapter to 502 EXCHANGE_ADAPTER_UNAVAILABLE without leaking the cause', async () => {
      fake.failNext(
        new UpstreamError('connect ECONNREFUSED 10.0.0.7:8081', { code: CODES.UNREACHABLE }),
      );
      const res = await call(ROUTES[0]!, 'na');
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: { code: string } }).error.code).toBe(
        'EXCHANGE_ADAPTER_UNAVAILABLE',
      );
      expect(res.body).not.toContain('10.0.0.7');
    });

    it('maps an unknown 4xx status to 502 EXCHANGE_ADAPTER_UNAVAILABLE', async () => {
      fake.failNext(rejected(418, 'TEAPOT', 'short and stout'));
      const res = await call(ROUTES[0]!, 'na');
      expect(res.statusCode).toBe(502);
    });

    it('maps an error without details to 502 EXCHANGE_ADAPTER_UNAVAILABLE', async () => {
      fake.failNext(new UpstreamError('odd', { code: 'SOMETHING_ELSE' }));
      const res = await call(ROUTES[0]!, 'na');
      expect(res.statusCode).toBe(502);
    });

    it('answers 404 EXCHANGE_NOT_FOUND for an unknown peer, through the fake', async () => {
      const res = await call({ method: 'GET', url: '/v1/exchange/exchanges/nobody' }, 'na');
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_NOT_FOUND');
    });
  });
});
