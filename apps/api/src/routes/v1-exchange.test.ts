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
  buildMappingContent,
  buildSchemaView,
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
/** A peer we copy records from: the one a sync can start for. */
const SOURCE_PEER = 'exchange-c.example.org';
const PEER_PACK = 'https://exchange-b.example.org/schemas/n/d/profile_1.0/attributes.yaml';
const OWN_PACK = 'https://exchange-a.example.org/schemas/n/d/profile_2.0/attributes.yaml';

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
  {
    name: 'get self',
    method: 'GET',
    url: '/v1/exchange/self',
    status: 200,
    operation: 'getSelf',
  },
  {
    name: 'publish self',
    method: 'POST',
    url: '/v1/exchange/self/publish',
    payload: { projectionTtl: 3600 },
    status: 200,
    operation: 'publishSelf',
  },
  {
    name: 'get mapping',
    method: 'GET',
    url: `/v1/exchange/exchanges/${PEER}/mapping?schemaPack=${encodeURIComponent(PEER_PACK)}`,
    status: 200,
    operation: 'getMapping',
  },
  {
    name: 'check mapping',
    method: 'POST',
    url: '/v1/exchange/mappings/check',
    payload: { content: '{"request":"$"}' },
    status: 200,
    operation: 'checkMapping',
  },
  {
    name: 'test mapping',
    method: 'POST',
    url: '/v1/exchange/mappings/test',
    payload: {
      exchangeId: PEER,
      schemaPack: PEER_PACK,
      mapTo: OWN_PACK,
      content: '{"request":"$"}',
      sample: { id: 1 },
    },
    status: 200,
    operation: 'testMapping',
  },
  {
    name: 'get schema',
    method: 'GET',
    url: `/v1/exchange/schemas?pack=${encodeURIComponent(OWN_PACK)}`,
    status: 200,
    operation: 'getSchema',
  },
  {
    name: 'set request mappings',
    method: 'PUT',
    url: '/v1/exchange/requests/req-seed-out/mappings',
    payload: { mappings: [{ schemaPack: PEER_PACK, mapTo: OWN_PACK, content: 'a: 1' }] },
    status: 200,
    operation: 'setRequestMappings',
  },
  {
    name: 'withdraw',
    method: 'POST',
    url: '/v1/exchange/requests/req-seed-out/withdraw',
    status: 200,
    operation: 'withdrawRequest',
  },
  {
    name: 'get request mapping',
    method: 'GET',
    url: `/v1/exchange/requests/req-seed-out/mapping?schemaPack=${encodeURIComponent(PEER_PACK)}`,
    status: 404,
    operation: 'getRequestMapping',
  },
  {
    name: 'sync',
    method: 'POST',
    url: `/v1/exchange/exchanges/${SOURCE_PEER}/sync`,
    status: 202,
    operation: 'syncExchange',
  },
  {
    name: 'resume pack',
    method: 'POST',
    url: `/v1/exchange/exchanges/${SOURCE_PEER}/packs/resume`,
    payload: { schemaPack: PEER_PACK },
    status: 200,
    operation: 'resumePack',
  },
];

describe('exchange routes /v1/exchange', () => {
  let app: FastifyInstance;
  let fake: ExchangeAdapterClientFake;
  let resolver: ActorResolverFake;

  function seedFake(): void {
    fake.seedExchanges([
      buildExchange({ id: PEER }),
      buildExchange({
        id: SOURCE_PEER,
        source: [PEER_PACK],
        schemaChecks: [
          {
            schemaPack: PEER_PACK,
            state: 'paused',
            reason: 'failures',
            seen: 10,
            failed: 2,
            checkedAt: 't',
          },
        ],
      }),
    ]);
    fake.seedPreviews([buildExchangePreview({ id: PEER })]);
    fake.seedRequests([
      buildHandshakeRequest({ requestId: 'req-seed-1', peer: PEER }),
      buildHandshakeRequest({
        requestId: 'req-seed-out',
        peer: PEER,
        direction: 'outgoing',
        schemaPacks: [PEER_PACK],
      }),
    ]);
    fake.seedEvents([buildHandshakeEvent({ exchangeId: PEER })]);
    fake.seedMappings(PEER, [buildMappingContent({ schemaPack: PEER_PACK, mapTo: OWN_PACK })]);
    fake.seedSchemas([buildSchemaView({ pack: OWN_PACK })]);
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
      expect((list.json() as { id: string }[]).map((e) => e.id)).toEqual([PEER, SOURCE_PEER]);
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

    it('reads this exchange, publishes it, and records the acting person', async () => {
      const before = await call(ROUTES[13]!, 'na');
      expect(before.json()).toMatchObject({ registered: false, published: false });
      const published = await call(ROUTES[14]!, 'na');
      expect(published.json()).toMatchObject({
        registered: true,
        published: true,
        revision: 1,
        projectionTtl: 3600,
      });
      const events = await fake.listEvents(
        { actor: 'x' },
        { exchangeId: 'exchange-a.example.org' },
      );
      expect(events.success && events.value[0]).toMatchObject({
        action: 'publish',
        actor: 'na@network.example',
      });
    });

    it('answers 404 EXCHANGE_NOT_FOUND on self when publishing is not configured', async () => {
      fake.seedSelf(null);
      for (const r of [ROUTES[13]!, ROUTES[14]!]) {
        const res = await call(r, 'na');
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_NOT_FOUND');
      }
    });

    it('reads a saved mapping, checks one, and tests one on a sample', async () => {
      const got = await call(ROUTES[15]!, 'na');
      expect(got.json()).toMatchObject({ schemaPack: PEER_PACK, format: 'json' });
      expect(fake.calls[0]?.operation).toBe('getMapping');

      const bad = await call(
        { method: 'POST', url: '/v1/exchange/mappings/check', payload: { content: '{' } },
        'na',
      );
      expect(bad.statusCode).toBe(200);
      expect(bad.json()).toMatchObject({ valid: false, errors: [{ line: 1 }] });

      const tested = await call(ROUTES[17]!, 'na');
      expect(tested.json()).toMatchObject({ source: 'sample', input: { id: 1 }, errors: [] });

      const schema = await call(ROUTES[18]!, 'na');
      expect(schema.json()).toMatchObject({ pack: OWN_PACK, fields: [{ name: 'name' }] });
    });

    it('sends mapping content through connect and set-mappings and returns the saved URL', async () => {
      const put = await call(
        {
          method: 'PUT',
          url: `/v1/exchange/exchanges/${PEER}/mappings`,
          payload: { mappings: [{ schemaPack: PEER_PACK, mapTo: OWN_PACK, content: 'a: 1' }] },
        },
        'na',
      );
      expect(put.statusCode).toBe(200);
      const saved = (put.json() as { schemaMappings: { mapping?: string }[] }).schemaMappings[0]!;
      expect(saved.mapping).toMatch(/^https:\/\//);
      expect(saved).not.toHaveProperty('content');

      const connect = await call(
        {
          method: 'POST',
          url: '/v1/exchange/exchanges',
          payload: {
            domain: 'c.example.org',
            schemaPacks: [PEER_PACK],
            mappings: [{ schemaPack: PEER_PACK, mapTo: OWN_PACK, content: 'a: 1' }],
          },
        },
        'na',
      );
      expect(connect.statusCode).toBe(201);
      expect((connect.json() as { mappings: { mapping?: string }[] }).mappings[0]?.mapping).toMatch(
        /\.yaml$/,
      );
    });

    it('changes the mappings of a pending request and withdraws it', async () => {
      const put = await call(ROUTES[19]!, 'na');
      expect(put.json()).toMatchObject({
        requestId: 'req-seed-out',
        mappings: [{ schemaPack: PEER_PACK, mapTo: OWN_PACK }],
      });
      expect((put.json() as { mappings: { mapping?: string }[] }).mappings[0]?.mapping).toMatch(
        /^https:\/\//,
      );
      const out = await call(ROUTES[20]!, 'na');
      expect(out.json()).toMatchObject({ state: 'withdrawn' });
      const events = await fake.listEvents({ actor: 'x' }, { exchangeId: PEER });
      expect(events.success && events.value[0]).toMatchObject({
        action: 'withdraw',
        actor: 'na@network.example',
      });
    });

    it('reads the saved mapping of a pack on a request, and answers 404 without one', async () => {
      const none = await call(ROUTES[21]!, 'na');
      expect(none.statusCode).toBe(404);
      expect((none.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_NOT_FOUND');
      await call(ROUTES[19]!, 'na');
      const got = await call(ROUTES[21]!, 'na');
      expect(got.json()).toMatchObject({ schemaPack: PEER_PACK, content: 'a: 1', format: 'yaml' });
      const unknown = await call(
        {
          ...ROUTES[21]!,
          url: `/v1/exchange/requests/nope/mapping?schemaPack=${encodeURIComponent(PEER_PACK)}`,
        },
        'na',
      );
      expect(unknown.statusCode).toBe(404);
    });

    it('answers the preview with the connection', async () => {
      const res = await call(
        { method: 'POST', url: '/v1/exchange/exchanges/preview', payload: { domain: PEER } },
        'na',
      );
      expect(res.json()).toMatchObject({
        connection: {
          status: 'active',
          grantedPacks: [],
          pendingRequestId: 'req-seed-out',
          pendingPacks: [PEER_PACK],
        },
      });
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
      ['publish with a negative ttl', 'POST', '/v1/exchange/self/publish', { projectionTtl: -5 }],
      [
        'publish with a fractional ttl',
        'POST',
        '/v1/exchange/self/publish',
        { projectionTtl: 1.5 },
      ],
      [
        'request mappings with an empty target',
        'PUT',
        '/v1/exchange/requests/r/mappings',
        { mappings: [{ schemaPack: 'a', mapTo: '' }] },
      ],
      ['request mappings without a list', 'PUT', '/v1/exchange/requests/r/mappings', {}],
      ['check without content', 'POST', '/v1/exchange/mappings/check', {}],
      ['check with empty content', 'POST', '/v1/exchange/mappings/check', { content: '' }],
      [
        'test without a mapTo',
        'POST',
        '/v1/exchange/mappings/test',
        { exchangeId: 'x', schemaPack: 'p', content: 'a' },
      ],
      [
        'test with a sample that is not an object',
        'POST',
        '/v1/exchange/mappings/test',
        { exchangeId: 'x', schemaPack: 'p', mapTo: 'q', content: 'a', sample: [1] },
      ],
      ['get mapping without a pack', 'GET', `/v1/exchange/exchanges/${PEER}/mapping`, undefined],
      ['get schema without a pack', 'GET', '/v1/exchange/schemas', undefined],
      [
        'mappings with empty content',
        'PUT',
        `/v1/exchange/exchanges/${PEER}/mappings`,
        { mappings: [{ schemaPack: 'a', mapTo: 'b', content: '' }] },
      ],
      [
        'mappings with an empty target',
        'PUT',
        `/v1/exchange/exchanges/${PEER}/mappings`,
        {
          mappings: [{ schemaPack: 'a', mapTo: '' }],
        },
      ],
    ] as const)('%s: 400 and no Adapter call', async (_n, method, url, payload) => {
      const res = await call({ method, url, ...(payload ? { payload } : {}) }, 'na');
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

    it.each([
      ['PUT', `/v1/exchange/exchanges/${PEER}/mappings`, { mappings: [] }],
      [
        'POST',
        '/v1/exchange/exchanges',
        { domain: 'c.example.org', schemaPacks: [PEER_PACK], mappings: [] },
      ],
    ] as const)(
      'passes a refused mapping on %s %s as 400 EXCHANGE_MAPPING_INVALID with its errors',
      async (method, url, payload) => {
        const errors = [{ message: 'bad expression', line: 4 }, { message: 'missing check' }];
        fake.failNext(
          new UpstreamError('the mapping does not check', {
            code: CODES.REJECTED,
            details: { status: 400, adapterCode: 'MAPPING_INVALID', errors },
          }),
        );
        const res = await call({ method, url, payload }, 'na');
        expect(res.statusCode).toBe(400);
        const body = res.json() as {
          error: { code: string; detail: string; fields: { errors: unknown } };
        };
        expect(body.error).toMatchObject({
          code: 'EXCHANGE_MAPPING_INVALID',
          detail: 'the mapping does not check',
        });
        expect(body.error.fields.errors).toEqual(errors);
      },
    );

    it.each([
      ['PACKS_ALREADY_GRANTED', 'EXCHANGE_PACKS_ALREADY_GRANTED'],
      ['REQUEST_PENDING', 'EXCHANGE_REQUEST_PENDING'],
    ])('passes a refused connect (%s) as 409 %s with the packs', async (adapterCode, code) => {
      fake.failNext(
        new UpstreamError('some packs are taken', {
          code: CODES.REJECTED,
          details: { status: 409, adapterCode, packs: [PEER_PACK] },
        }),
      );
      const res = await call(
        {
          method: 'POST',
          url: '/v1/exchange/exchanges',
          payload: { domain: PEER, schemaPacks: [PEER_PACK], mappings: [] },
        },
        'na',
      );
      expect(res.statusCode).toBe(409);
      const body = res.json() as { error: { code: string; detail: string; fields: unknown } };
      expect(body.error).toMatchObject({
        code,
        detail: 'some packs are taken',
        fields: { packs: [PEER_PACK] },
      });
    });

    it('answers 409 EXCHANGE_SYNC_RUNNING when a sync is already running', async () => {
      fake.failNext(
        new UpstreamError('a sync is already running; try again when it ends', {
          code: CODES.REJECTED,
          details: { status: 409, adapterCode: 'SYNC_RUNNING' },
        }),
      );
      const res = await call(
        { method: 'POST', url: `/v1/exchange/exchanges/${SOURCE_PEER}/sync` },
        'na',
      );
      expect(res.statusCode).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_SYNC_RUNNING');
    });

    it('answers 409 EXCHANGE_CONFLICT for a resume of a pack that is not paused', async () => {
      const url = `/v1/exchange/exchanges/${SOURCE_PEER}/packs/resume`;
      const first = await call({ method: 'POST', url, payload: { schemaPack: PEER_PACK } }, 'na');
      expect(first.statusCode).toBe(200);
      const again = await call({ method: 'POST', url, payload: { schemaPack: PEER_PACK } }, 'na');
      expect(again.statusCode).toBe(409);
      expect((again.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_CONFLICT');
    });

    it('answers 409 EXCHANGE_NOT_PENDING for a change to a request that is not ours and pending', async () => {
      for (const r of [
        { method: 'POST', url: '/v1/exchange/requests/req-seed-1/withdraw' },
        {
          method: 'PUT',
          url: '/v1/exchange/requests/req-seed-1/mappings',
          payload: { mappings: [] },
        },
      ] as const) {
        const res = await call(r, 'na');
        expect(res.statusCode).toBe(409);
        const body = res.json() as { error: { code: string; fields?: unknown } };
        expect(body.error.code).toBe('EXCHANGE_NOT_PENDING');
        expect(body.error.fields).toBeUndefined();
      }
    });

    it('passes a refused mapping with no errors list as an empty list', async () => {
      fake.failNext(rejected(400, 'MAPPING_INVALID', 'no'));
      const res = await call(ROUTES[0]!, 'na');
      expect(
        (res.json() as { error: { fields: { errors: unknown } } }).error.fields.errors,
      ).toEqual([]);
    });

    it('keeps another 400 as EXCHANGE_BAD_REQUEST, without fields', async () => {
      fake.failNext(rejected(400, 'INVALID_REQUEST', 'bad'));
      const res = await call(ROUTES[0]!, 'na');
      const body = res.json() as { error: { code: string; fields?: unknown } };
      expect(body.error.code).toBe('EXCHANGE_BAD_REQUEST');
      expect(body.error.fields).toBeUndefined();
    });

    it('answers 409 EXCHANGE_NO_SAMPLE when there is no live record and no sample', async () => {
      const res = await call(
        {
          method: 'POST',
          url: '/v1/exchange/mappings/test',
          payload: { exchangeId: PEER, schemaPack: PEER_PACK, mapTo: OWN_PACK, content: '{}' },
        },
        'na',
      );
      expect(res.statusCode).toBe(409);
      expect((res.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_NO_SAMPLE');
    });

    it('answers 404 EXCHANGE_NOT_FOUND for a pack with no mapping or an unknown schema', async () => {
      for (const url of [
        `/v1/exchange/exchanges/${PEER}/mapping?schemaPack=nothing`,
        '/v1/exchange/schemas?pack=nothing',
      ]) {
        const res = await call({ method: 'GET', url }, 'na');
        expect(res.statusCode).toBe(404);
        expect((res.json() as { error: { code: string } }).error.code).toBe('EXCHANGE_NOT_FOUND');
      }
    });

    it('answers 502 EXCHANGE_ADAPTER_UNAVAILABLE for an Adapter that is down, on the new routes', async () => {
      for (const r of ROUTES.slice(15)) {
        fake.failNext();
        const res = await call(r, 'na');
        expect(res.statusCode).toBe(502);
        expect((res.json() as { error: { code: string } }).error.code).toBe(
          'EXCHANGE_ADAPTER_UNAVAILABLE',
        );
      }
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
