/**
 * Route tests for the verification config routes of the api app
 * (`/v1/instance/verification/configs/*`): who may call them, each status,
 * the field error codes, `If-Match` and `Idempotency-Key`.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import { verificationConfigHash } from '@aggregator-dpg/network-config/verification-config-hash';
import { buildApp } from '../app.js';
import { config } from '../config.js';
import { ProblemSchema } from '../errors/openapi.js';
import { _resetJwks, _setAccessTokenVerifier } from '../services/auth/access-token.js';
import { _setIdempotencyStore } from '../services/idempotency-store/index.js';
import { InMemoryIdempotencyStore } from '../services/idempotency-store/memory.js';
import { getIdentityStore } from '../services/identity-store/index.js';
import { _setNetworkConfig } from '../services/network-config.js';
import {
  OrganisationStoreFake,
  _setOrganisationStore,
  buildOrganisation,
} from '../services/organisation-store/index.js';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../services/user-store/index.js';
import {
  CachedVerificationConfigStore,
  VerificationConfigStoreFake,
  _setVerificationConfigStore,
  buildVerificationConfig,
  findActiveVerificationConfig,
  type VerificationConfigCacheClient,
  type VerificationConfigStoreResult,
} from '../services/verification-config/index.js';
import {
  VerificationConfigListResponseSchema,
  VerificationConfigRecordSchema,
} from './v1-instance-verification-configs.js';

const ROOT = '00000000-0000-4000-8000-000000000001';
const ORG_A = '00000000-0000-4000-8000-00000000000a';
const NA = '00000000-0000-4000-8000-0000000000a0';
const OWNER_A = '00000000-0000-4000-8000-0000000000aa';
const COORD = '00000000-0000-4000-8000-0000000000c3';
const MISSING_ID = '00000000-0000-4000-8000-0000000000ff';

const BASE = '/v1/instance/verification/configs';

/** Token to the claims the fake verifier returns. */
const TOKENS = {
  na: { sub: 'vc-sub-na', preferred_username: 'na@net.org' },
  a: { sub: 'vc-sub-a', preferred_username: 'a@a.org' },
  coord: { sub: 'vc-sub-c3', preferred_username: 'c3@x.org', user_id: COORD },
} as const;
type Who = keyof typeof TOKENS;

const SEEKER_V1 = {
  title: 'Seeker Profile',
  required: ['name'],
  properties: {
    name: { type: 'string' },
    phone: { type: 'string' },
    location: { type: 'string' },
    email: { type: 'string' },
  },
};
const SEEKER_V2 = {
  title: 'Seeker Profile 2',
  properties: { name: { type: 'string' }, phone: { type: 'string' } },
};

/** A network config whose `seeker` profile type has two item schemas with attributes. */
function networkConfig(v1: Record<string, unknown> = SEEKER_V1) {
  const base = buildBlueDotConfig();
  const seeker = base.domains['seeker'];
  if (!seeker) throw new Error('fixture has no seeker profile type');
  return {
    ...base,
    domains: { ...base.domains, seeker: { ...seeker, schema: v1 } },
    network: {
      ...base.network,
      domains: base.network.domains.map((domain) =>
        domain.id === 'seeker'
          ? { ...domain, item_schemas: { 'profile_1.0': v1, 'profile_2.0': SEEKER_V2 } }
          : domain,
      ),
    },
  };
}

const DEFAULT_ATTRIBUTES = [
  { key: 'name', required: true },
  { key: 'phone', required: true },
  { key: 'location', required: false },
];

/** The content hash of a seeker `profile_1.0` config with these attributes. */
const hashOf = (attributes: { key: string; required: boolean }[] = DEFAULT_ATTRIBUTES) =>
  verificationConfigHash({
    config_type: 'vc',
    profile_type: 'seeker',
    schema_version: 'profile_1.0',
    attributes,
  });

/** A valid create body for the seeker scope. */
function createBody(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    config_type: 'vc',
    profile_type: 'seeker',
    schema_version: 'profile_1.0',
    name: 'Seeker credential',
    description: 'Details that go into the seeker credential.',
    attributes: DEFAULT_ATTRIBUTES,
    ...overrides,
  };
}

const storeDown: VerificationConfigStoreResult<never> = {
  ok: false,
  error: { code: 'DB_UNAVAILABLE', message: 'forced' },
};

describe('verification config routes', () => {
  let app: FastifyInstance;
  let store: VerificationConfigStoreFake;
  const savedProviders = config.CREDENTIAL_PROVIDERS;

  beforeEach(async () => {
    _resetJwks();
    const orgs = new OrganisationStoreFake();
    orgs.seedRoot(
      buildOrganisation({
        id: ROOT,
        slug: 'network',
        displayName: 'The Network',
        status: 'active',
        ownerUserId: NA,
        ownerEmail: 'na@net.org',
        depth: 0,
      }),
    );
    orgs.seed([
      buildOrganisation({
        id: ORG_A,
        parentId: ROOT,
        slug: 'org-a',
        displayName: 'Alpha',
        status: 'active',
        ownerUserId: OWNER_A,
        ownerEmail: 'a@a.org',
        ownerKcSub: TOKENS.a.sub,
      }),
    ]);
    const coordinators = new UserStoreFake();
    coordinators.seed([
      buildCoordinator({ id: COORD, parentOrgId: ORG_A, status: 'active', type: 'seeker' }),
    ]);
    const identities = getIdentityStore();
    await identities.link(NA, 'keycloak', TOKENS.na.sub, 'admin');
    await identities.link(OWNER_A, 'keycloak', TOKENS.a.sub, 'admin');
    await identities.link(COORD, 'keycloak', TOKENS.coord.sub, 'coordinator');

    store = new VerificationConfigStoreFake();
    _setUserStore(coordinators);
    _setOrganisationStore(orgs);
    _setVerificationConfigStore(store);
    _setIdempotencyStore(new InMemoryIdempotencyStore());
    _setNetworkConfig(networkConfig());
    _setAccessTokenVerifier(async (token) => {
      const claims = Object.entries(TOKENS).find(([name]) => name === token)?.[1];
      if (!claims) throw new Error('invalid token');
      return { azp: 'aggregator-portal', ...claims };
    });
    config.CREDENTIAL_PROVIDERS = [
      { key: 'ooru', uses: ['vc'] },
      { key: 'snap-kyc', uses: ['verification'] },
    ];

    app = await buildApp();
  });

  afterEach(async () => {
    vi.restoreAllMocks();
    await app?.close();
  });

  afterAll(() => {
    _setUserStore(null);
    _setOrganisationStore(null);
    _setVerificationConfigStore(null);
    _setIdempotencyStore(null);
    _setNetworkConfig(null);
    _setAccessTokenVerifier(null);
    config.CREDENTIAL_PROVIDERS = savedProviders;
  });

  const auth = (who: Who) => ({ authorization: `Bearer ${who}` });
  const get = (url: string, who: Who = 'na') =>
    app.inject({ method: 'GET', url, headers: auth(who) });
  const create = (payload: object, headers: Record<string, string> = {}, who: Who = 'na') =>
    app.inject({
      method: 'POST',
      url: `${BASE}/create`,
      headers: { ...auth(who), ...headers },
      payload,
    });
  const update = (id: string, payload: object, ifMatch?: string, who: Who = 'na') =>
    app.inject({
      method: 'PATCH',
      url: `${BASE}/update/${id}`,
      headers: { ...auth(who), ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }) },
      payload,
    });
  const retire = (id: string, ifMatch?: string, who: Who = 'na') =>
    app.inject({
      method: 'POST',
      url: `${BASE}/retire/${id}`,
      headers: { ...auth(who), ...(ifMatch === undefined ? {} : { 'if-match': ifMatch }) },
    });

  const recordOf = (res: { json: () => unknown }) =>
    VerificationConfigRecordSchema.parse(res.json());
  const problemOf = (res: { json: () => unknown }) => ProblemSchema.parse(res.json());

  /** Creates a config through the API and returns its record. */
  async function created(overrides: Record<string, unknown> = {}) {
    const res = await create(createBody(overrides));
    expect(res.statusCode).toBe(201);
    return recordOf(res);
  }

  describe('who may call', () => {
    const calls: [string, (who: Who) => Promise<{ statusCode: number; json: () => unknown }>][] = [
      ['list', (who) => get(`${BASE}/list`, who)],
      ['create', (who) => create(createBody(), {}, who)],
      ['read', (who) => get(`${BASE}/read/${MISSING_ID}`, who)],
      ['update', (who) => update(MISSING_ID, { name: 'x' }, '"1"', who)],
      ['retire', (who) => retire(MISSING_ID, '"1"', who)],
    ];

    it.each(calls)('%s refuses an org owner and a coordinator with 403', async (_name, call) => {
      for (const who of ['a', 'coord'] as const) {
        const res = await call(who);
        expect(res.statusCode).toBe(403);
        expect(problemOf(res).code).toBe('forbidden');
      }
    });

    it('answers 401 without a token', async () => {
      expect((await app.inject({ method: 'GET', url: `${BASE}/list` })).statusCode).toBe(401);
    });
  });

  describe('POST create', () => {
    it('answers 201 with the record, Location and ETag', async () => {
      const res = await create(
        createBody({ settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' } }),
      );
      expect(res.statusCode).toBe(201);
      const record = recordOf(res);
      expect(res.headers.location).toBe(`${BASE}/read/${record.config_id}`);
      expect(res.headers.etag).toBe('"1"');
      expect(record).toEqual({
        config_id: record.config_id,
        config_type: 'vc',
        profile_type: 'seeker',
        schema_version: 'profile_1.0',
        name: 'Seeker credential',
        description: 'Details that go into the seeker credential.',
        attributes: [
          { key: 'name', required: true },
          { key: 'phone', required: true },
          { key: 'location', required: false },
        ],
        attributes_hash: hashOf(),
        settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
        status: 'active',
        unknown_keys: [],
        version: 1,
        created_at: record.created_at,
        updated_at: record.created_at,
        updated_by: NA,
        retired_at: null,
      });
      expect(res.json()).not.toHaveProperty('created_by');
    });

    it('stores the acting admin as creator and last editor', async () => {
      const record = await created();
      const stored = await store.read(record.config_id);
      expect(stored.ok && stored.value?.createdBy).toBe(NA);
      expect(stored.ok && stored.value?.updatedBy).toBe(NA);
    });

    it('refuses a provider that is enabled for verification only', async () => {
      const res = await create(createBody({ settings: { credential_provider: 'snap-kyc' } }));
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]).toMatchObject({
        pointer: '/settings/credential_provider',
        code: 'unknown_credential_provider',
      });
    });

    it('defaults description to null and settings to an empty object', async () => {
      const body = createBody();
      delete body.description;
      const res = await create(body);
      expect(res.statusCode).toBe(201);
      expect(recordOf(res)).toMatchObject({ description: null, settings: {} });
    });

    it.each([
      ['a missing name', { name: undefined }, '/name'],
      ['a blank name', { name: '   ' }, '/name'],
      ['a name over 80 characters', { name: 'n'.repeat(81) }, '/name'],
      ['a description over 500 characters', { description: 'd'.repeat(501) }, '/description'],
      ['an unknown config type', { config_type: 'badge' }, '/config_type'],
      ['no attributes', { attributes: [] }, '/attributes'],
      [
        'an attribute without required',
        { attributes: [{ key: 'name' }] },
        '/attributes/0/required',
      ],
      ['settings that are not an object', { settings: 'x' }, '/settings'],
    ])('answers 400 for %s', async (_name, overrides, pointer) => {
      const res = await create(createBody(overrides));
      expect(res.statusCode).toBe(400);
      const problem = problemOf(res);
      expect(problem.code).toBe('schema_validation');
      expect(problem.errors?.map((error) => error.pointer)).toContain(pointer);
    });

    it('refuses a field the server sets', async () => {
      const res = await create(createBody({ status: 'retired' }));
      expect(res.statusCode).toBe(400);
      expect((await get(`${BASE}/list?status=all`)).json()).toMatchObject({ data: [] });
    });

    it.each([
      ['unknown_profile_type', { profile_type: 'nobody' }, '/profile_type'],
      ['unknown_schema_version', { schema_version: 'profile_9.0' }, '/schema_version'],
      [
        'unknown_attribute',
        {
          attributes: [
            { key: 'name', required: true },
            { key: 'shoe_size', required: false },
          ],
        },
        '/attributes/1/key',
      ],
      [
        'duplicate_attribute',
        {
          attributes: [
            { key: 'name', required: true },
            { key: 'name', required: false },
          ],
        },
        '/attributes/1/key',
      ],
      ['no_required_attribute', { attributes: [{ key: 'name', required: false }] }, '/attributes'],
      ['invalid_settings', { settings: { colour: 'blue' } }, '/settings/colour'],
      [
        'unknown_credential_provider',
        { settings: { credential_provider: 'acme' } },
        '/settings/credential_provider',
      ],
    ])('answers 400 with the field error %s', async (code, overrides, pointer) => {
      const res = await create(createBody(overrides));
      expect(res.statusCode).toBe(400);
      expect(res.headers['content-type']).toContain('application/problem+json');
      const problem = problemOf(res);
      expect(problem.code).toBe('schema_validation');
      expect(problem.errors).toEqual([{ pointer, code, detail: expect.any(String) }]);
      expect(problem.errors?.[0]?.detail).not.toBe('');
    });

    it('answers a broken rule with exactly this problem body', async () => {
      const res = await create(
        createBody({
          attributes: [
            { key: 'name', required: true },
            { key: 'shoe_size', required: false },
          ],
        }),
      );
      expect(res.statusCode).toBe(400);
      const body = z.record(z.string(), z.unknown()).parse(res.json());
      const requestId = String(body.request_id);
      expect(res.headers['x-request-id']).toBe(requestId);
      expect(body).toEqual({
        type: 'https://docs.bluedotseconomy.org/errors/schema_validation',
        title: 'Invalid input',
        status: 400,
        detail: 'One or more fields failed validation.',
        code: 'schema_validation',
        request_id: requestId,
        errors: [
          {
            pointer: '/attributes/1/key',
            code: 'unknown_attribute',
            detail: 'The schema does not have this attribute.',
          },
        ],
        error: {
          code: 'SCHEMA_VALIDATION',
          title: 'Invalid input',
          detail: 'One or more fields failed validation.',
          fields: {
            issues: [
              {
                instancePath: '/attributes/1/key',
                keyword: 'unknown_attribute',
                message: 'The schema does not have this attribute.',
              },
            ],
          },
          requestId,
          timestamp: expect.any(String),
        },
      });
    });

    it('reports every broken rule in one answer', async () => {
      const res = await create(
        createBody({
          attributes: [
            { key: 'shoe_size', required: false },
            { key: 'shoe_size', required: false },
          ],
          settings: { credential_provider: 'acme' },
        }),
      );
      expect(problemOf(res).errors?.map((error) => `${error.pointer} ${error.code}`)).toEqual([
        '/attributes/0/key unknown_attribute',
        '/attributes/1/key unknown_attribute',
        '/attributes/1/key duplicate_attribute',
        '/attributes no_required_attribute',
        '/settings/credential_provider unknown_credential_provider',
      ]);
    });

    it('refuses any provider when the instance allows none', async () => {
      config.CREDENTIAL_PROVIDERS = [];
      const res = await create(createBody({ settings: { credential_provider: 'ooru' } }));
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]?.code).toBe('unknown_credential_provider');
    });

    it('accepts a key of another schema version of the profile type only for that version', async () => {
      const attributes = [{ key: 'email', required: true }];
      expect((await create(createBody({ attributes }))).statusCode).toBe(201);
      const res = await create(createBody({ schema_version: 'profile_2.0', attributes }));
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]?.code).toBe('unknown_attribute');
    });

    it('answers 409 verification_config_exists for a scope that has an active config', async () => {
      await created();
      const res = await create(createBody({ attributes: [{ key: 'name', required: true }] }));
      expect(res.statusCode).toBe(409);
      expect(problemOf(res).code).toBe('verification_config_exists');
    });

    it('answers 409 verification_config_duplicate for content an active config has', async () => {
      const first = await created();
      // Same type and hash in another scope cannot come from the API, so the row is seeded.
      store.seed([
        buildVerificationConfig({
          id: MISSING_ID,
          profileType: 'provider',
          attributesHash: first.attributes_hash,
        }),
      ]);
      await retire(first.config_id, '"1"');
      const res = await create(createBody());
      expect(res.statusCode).toBe(409);
      expect(problemOf(res).code).toBe('verification_config_duplicate');
    });

    it('answers 503 when the store is unavailable', async () => {
      vi.spyOn(store, 'create').mockResolvedValue(storeDown);
      const res = await create(createBody());
      expect(res.statusCode).toBe(503);
      expect(problemOf(res).code).toBe('db_unavailable');
    });

    describe('with Idempotency-Key', () => {
      it('returns the first answer for the same key and body, and creates once', async () => {
        const first = await create(createBody(), { 'idempotency-key': 'k-1' });
        const second = await create(createBody(), { 'idempotency-key': 'k-1' });
        expect(first.statusCode).toBe(201);
        expect(second.statusCode).toBe(201);
        expect(second.json()).toEqual(first.json());
        expect(second.headers.location).toBe(first.headers.location);
        expect(second.headers.etag).toBe('"1"');
        const listed = VerificationConfigListResponseSchema.parse(
          (await get(`${BASE}/list`)).json(),
        );
        expect(listed.data).toHaveLength(1);
      });

      it('answers 422 for the same key with another body', async () => {
        await create(createBody(), { 'idempotency-key': 'k-1' });
        const res = await create(createBody({ name: 'Other' }), { 'idempotency-key': 'k-1' });
        expect(res.statusCode).toBe(422);
        expect(problemOf(res).code).toBe('idempotency_key_reused');
      });

      it('lets a retry run again after a failed create', async () => {
        const bad = await create(createBody({ profile_type: 'nobody' }), {
          'idempotency-key': 'k-1',
        });
        expect(bad.statusCode).toBe(400);
        const retry = await create(createBody({ profile_type: 'nobody' }), {
          'idempotency-key': 'k-1',
        });
        expect(retry.statusCode).toBe(400);
      });

      it('without a key, a repeat is refused as an existing config', async () => {
        await created();
        expect((await create(createBody())).statusCode).toBe(409);
      });
    });
  });

  describe('GET read', () => {
    it('answers 200 with the record and its version as ETag', async () => {
      const record = await created();
      const res = await get(`${BASE}/read/${record.config_id}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"1"');
      expect(recordOf(res)).toEqual(record);
    });

    it('answers 404 verification_config_not_found for an id no config has', async () => {
      const res = await get(`${BASE}/read/${MISSING_ID}`);
      expect(res.statusCode).toBe(404);
      expect(problemOf(res).code).toBe('verification_config_not_found');
    });

    it('answers 400 for an id that is not a uuid, without a store call', async () => {
      const read = vi.spyOn(store, 'read');
      const res = await get(`${BASE}/read/not-a-uuid`);
      expect(res.statusCode).toBe(400);
      expect(read).not.toHaveBeenCalled();
    });

    it('reads a retired config', async () => {
      const record = await created();
      await retire(record.config_id, '"1"');
      const res = await get(`${BASE}/read/${record.config_id}`);
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"2"');
      const read = recordOf(res);
      expect(read.status).toBe('retired');
      expect(read.retired_at).not.toBeNull();
    });

    it('lists the keys the schema no longer has in unknown_keys', async () => {
      const record = await created();
      _setNetworkConfig(
        networkConfig({ properties: { name: { type: 'string' }, phone: { type: 'string' } } }),
      );
      const read = recordOf(await get(`${BASE}/read/${record.config_id}`));
      expect(read.unknown_keys).toEqual(['location']);
      expect(read.attributes).toHaveLength(3);
    });

    it('lists every key as unknown when the schema version is gone', async () => {
      store.seed([buildVerificationConfig({ schemaVersion: 'profile_0.1' })]);
      const read = recordOf(await get(`${BASE}/read/${buildVerificationConfig().id}`));
      expect(read.unknown_keys).toEqual(['name', 'phone', 'location']);
    });

    it('lists every key as unknown when the profile type is gone', async () => {
      store.seed([buildVerificationConfig({ profileType: 'gone' })]);
      const read = recordOf(await get(`${BASE}/read/${buildVerificationConfig().id}`));
      expect(read.unknown_keys).toEqual(['name', 'phone', 'location']);
    });

    it('answers 503 when the store is unavailable', async () => {
      vi.spyOn(store, 'read').mockResolvedValue(storeDown);
      expect((await get(`${BASE}/read/${MISSING_ID}`)).statusCode).toBe(503);
    });
  });

  describe('GET list', () => {
    const idOf = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
    const listOf = async (query = '') => {
      const res = await get(`${BASE}/list${query}`);
      expect(res.statusCode).toBe(200);
      return VerificationConfigListResponseSchema.parse(res.json());
    };

    beforeEach(() => {
      store.seed([
        buildVerificationConfig({
          id: idOf(1),
          createdAt: new Date('2026-01-01T00:00:00Z'),
          attributesHash: '1'.repeat(64),
        }),
        buildVerificationConfig({
          id: idOf(2),
          schemaVersion: 'profile_2.0',
          createdAt: new Date('2026-01-02T00:00:00Z'),
          attributesHash: '2'.repeat(64),
        }),
        buildVerificationConfig({
          id: idOf(3),
          profileType: 'provider',
          schemaVersion: 'job_posting_1.0',
          createdAt: new Date('2026-01-03T00:00:00Z'),
          attributesHash: '3'.repeat(64),
        }),
        buildVerificationConfig({
          id: idOf(4),
          status: 'retired',
          version: 2,
          retiredAt: new Date('2026-01-05T00:00:00Z'),
          retiredBy: NA,
          createdAt: new Date('2026-01-04T00:00:00Z'),
          attributesHash: '4'.repeat(64),
        }),
      ]);
    });

    it('returns active configs by default, newest first', async () => {
      const page = await listOf();
      expect(page.data.map((record) => record.config_id)).toEqual([idOf(3), idOf(2), idOf(1)]);
      expect(page.next_cursor).toBeNull();
    });

    it('filters by status', async () => {
      expect((await listOf('?status=retired')).data.map((r) => r.config_id)).toEqual([idOf(4)]);
      expect((await listOf('?status=all')).data).toHaveLength(4);
      expect((await listOf('?status=active')).data).toHaveLength(3);
    });

    it('filters by config type, profile type and schema version', async () => {
      expect((await listOf('?config_type=vc')).data).toHaveLength(3);
      expect((await listOf('?profile_type=seeker')).data.map((r) => r.config_id)).toEqual([
        idOf(2),
        idOf(1),
      ]);
      expect(
        (await listOf('?profile_type=seeker&schema_version=profile_2.0')).data.map(
          (r) => r.config_id,
        ),
      ).toEqual([idOf(2)]);
      expect((await listOf('?profile_type=nobody')).data).toEqual([]);
    });

    it('computes unknown_keys for each record', async () => {
      const page = await listOf('?profile_type=seeker');
      expect(page.data.map((record) => record.unknown_keys)).toEqual([['location'], []]);
    });

    it('pages with limit and cursor', async () => {
      const first = await listOf('?status=all&limit=3');
      expect(first.data.map((r) => r.config_id)).toEqual([idOf(4), idOf(3), idOf(2)]);
      expect(first.next_cursor).not.toBeNull();
      const second = await listOf(
        `?status=all&limit=3&cursor=${encodeURIComponent(first.next_cursor ?? '')}`,
      );
      expect(second.data.map((r) => r.config_id)).toEqual([idOf(1)]);
      expect(second.next_cursor).toBeNull();
    });

    it('answers 400 for a bad cursor', async () => {
      const res = await get(`${BASE}/list?cursor=nope`);
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).code).toBe('schema_validation');
    });

    it.each(['?limit=0', '?limit=101', '?status=deleted', '?config_type=badge'])(
      'answers 400 for %s',
      async (query) => {
        expect((await get(`${BASE}/list${query}`)).statusCode).toBe(400);
      },
    );

    it('answers 503 when the store is unavailable', async () => {
      vi.spyOn(store, 'list').mockResolvedValue(storeDown);
      expect((await get(`${BASE}/list`)).statusCode).toBe(503);
    });
  });

  describe('PATCH update', () => {
    it('answers 200 with the new record and ETag', async () => {
      const record = await created();
      const res = await update(record.config_id, { name: 'Renamed' }, '"1"');
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"2"');
      const updated = recordOf(res);
      expect(updated).toMatchObject({ name: 'Renamed', version: 2, updated_by: NA });
      expect(updated.attributes_hash).toBe(record.attributes_hash);
    });

    it('accepts a merge patch content type', async () => {
      const record = await created();
      const res = await app.inject({
        method: 'PATCH',
        url: `${BASE}/update/${record.config_id}`,
        headers: {
          ...auth('na'),
          'if-match': '"1"',
          'content-type': 'application/merge-patch+json',
        },
        payload: JSON.stringify({ name: 'Renamed' }),
      });
      expect(res.statusCode).toBe(200);
      expect(recordOf(res).name).toBe('Renamed');
    });

    it('answers 428 precondition_required without If-Match', async () => {
      const record = await created();
      const res = await update(record.config_id, { name: 'Renamed' });
      expect(res.statusCode).toBe(428);
      expect(problemOf(res).code).toBe('precondition_required');
    });

    it.each(['*', 'W/"1"', '1'])('answers 428 for the If-Match value %s', async (ifMatch) => {
      const record = await created();
      const res = await update(record.config_id, { name: 'Renamed' }, ifMatch);
      expect(res.statusCode).toBe(428);
    });

    it.each(['"2"', '"0"', '"abc"', '"1.0"'])(
      'answers 412 precondition_failed for the If-Match value %s',
      async (ifMatch) => {
        const record = await created();
        const res = await update(record.config_id, { name: 'Renamed' }, ifMatch);
        expect(res.statusCode).toBe(412);
        expect(problemOf(res).code).toBe('precondition_failed');
        const read = recordOf(await get(`${BASE}/read/${record.config_id}`));
        expect(read.name).toBe('Seeker credential');
      },
    );

    it('answers 412 when the config changed after it was read', async () => {
      const record = await created();
      expect((await update(record.config_id, { name: 'First' }, '"1"')).statusCode).toBe(200);
      expect((await update(record.config_id, { name: 'Second' }, '"1"')).statusCode).toBe(412);
    });

    it('answers 404 for an id no config has', async () => {
      const res = await update(MISSING_ID, { name: 'Renamed' }, '"1"');
      expect(res.statusCode).toBe(404);
      expect(problemOf(res).code).toBe('verification_config_not_found');
    });

    it('answers 409 verification_config_retired for a retired config', async () => {
      const record = await created();
      await retire(record.config_id, '"1"');
      const res = await update(record.config_id, { name: 'Renamed' }, '"2"');
      expect(res.statusCode).toBe(409);
      expect(problemOf(res).code).toBe('verification_config_retired');
    });

    it('answers 409 verification_config_duplicate for content another active config has', async () => {
      const record = await created();
      const attributes = [{ key: 'name', required: true }];
      store.seed([
        buildVerificationConfig({
          id: MISSING_ID,
          profileType: 'provider',
          attributesHash: hashOf(attributes),
        }),
      ]);
      const res = await update(record.config_id, { attributes }, '"1"');
      expect(res.statusCode).toBe(409);
      expect(problemOf(res).code).toBe('verification_config_duplicate');
    });

    it.each([
      ['an empty body', {}],
      ['a scope field', { profile_type: 'provider' }],
      ['a blank name', { name: ' ' }],
      ['no attributes', { attributes: [] }],
    ])('answers 400 for %s', async (_name, body) => {
      const record = await created();
      const res = await update(record.config_id, body, '"1"');
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).code).toBe('schema_validation');
    });

    it('checks the patch against the stored scope', async () => {
      const record = await created();
      const res = await update(
        record.config_id,
        { attributes: [{ key: 'shoe_size', required: true }] },
        '"1"',
      );
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors).toEqual([
        { pointer: '/attributes/0/key', code: 'unknown_attribute', detail: expect.any(String) },
      ]);
    });

    it('checks the stored content together with the patch', async () => {
      const record = await created();
      // The schema lost `location` after the config was saved.
      _setNetworkConfig(
        networkConfig({ properties: { name: { type: 'string' }, phone: { type: 'string' } } }),
      );
      const rename = await update(record.config_id, { name: 'Renamed' }, '"1"');
      expect(rename.statusCode).toBe(400);
      expect(problemOf(rename).errors).toEqual([
        { pointer: '/attributes/2/key', code: 'unknown_attribute', detail: expect.any(String) },
      ]);

      const fixed = await update(
        record.config_id,
        { name: 'Renamed', attributes: [{ key: 'name', required: true }] },
        '"1"',
      );
      expect(fixed.statusCode).toBe(200);
      expect(recordOf(fixed).unknown_keys).toEqual([]);
    });

    it('checks new settings against the stored config type', async () => {
      const record = await created();
      const res = await update(
        record.config_id,
        { settings: { credential_provider: 'acme' } },
        '"1"',
      );
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]).toMatchObject({
        pointer: '/settings/credential_provider',
        code: 'unknown_credential_provider',
      });
    });

    it('merges settings key by key and keeps a key the patch does not send', async () => {
      const record = await created({
        settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
      });
      const res = await update(
        record.config_id,
        { settings: { credential_template: 'seeker-v2' } },
        '"1"',
      );
      expect(res.statusCode).toBe(200);
      expect(recordOf(res).settings).toEqual({
        credential_provider: 'ooru',
        credential_template: 'seeker-v2',
      });
    });

    it('removes a settings key sent as null', async () => {
      const record = await created({
        settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
      });
      const res = await update(
        record.config_id,
        { settings: { credential_provider: null } },
        '"1"',
      );
      expect(res.statusCode).toBe(200);
      expect(recordOf(res).settings).toEqual({ credential_template: 'seeker-v1' });
      const read = await get(`${BASE}/read/${record.config_id}`);
      expect(recordOf(read).settings).toEqual({ credential_template: 'seeker-v1' });
    });

    it('keeps the settings and the version when the patch sends empty settings', async () => {
      const settings = { credential_provider: 'ooru', credential_template: 'seeker-v1' };
      const record = await created({ settings });
      const res = await update(record.config_id, { settings: {} }, '"1"');
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"1"');
      expect(recordOf(res).settings).toEqual(settings);
    });

    it('refuses a settings key the config type does not have', async () => {
      const record = await created();
      const res = await update(record.config_id, { settings: { colour: 'blue' } }, '"1"');
      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]).toMatchObject({
        pointer: '/settings/colour',
        code: 'invalid_settings',
      });
    });

    it('clears the description with null and keeps it when absent', async () => {
      const record = await created();
      const renamed = recordOf(await update(record.config_id, { name: 'Renamed' }, '"1"'));
      expect(renamed.description).toBe('Details that go into the seeker credential.');
      const cleared = recordOf(await update(record.config_id, { description: null }, '"2"'));
      expect(cleared.description).toBeNull();
      expect(cleared.version).toBe(3);
    });

    it('recomputes the hash when the attributes change', async () => {
      const record = await created();
      const attributes = [
        { key: 'name', required: true },
        { key: 'email', required: false },
      ];
      const updated = recordOf(await update(record.config_id, { attributes }, '"1"'));
      expect(updated.attributes).toEqual(attributes);
      expect(updated.attributes_hash).toBe(hashOf(attributes));
      expect(updated.attributes_hash).not.toBe(record.attributes_hash);
    });

    it('keeps the version when the patch changes nothing', async () => {
      const record = await created();
      const res = await update(
        record.config_id,
        { name: record.name, attributes: record.attributes },
        '"1"',
      );
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"1"');
      expect(recordOf(res)).toEqual(record);
    });

    it('answers 503 when the store is unavailable', async () => {
      const record = await created();
      vi.spyOn(store, 'update').mockResolvedValue(storeDown);
      expect((await update(record.config_id, { name: 'Renamed' }, '"1"')).statusCode).toBe(503);
    });
  });

  describe('PATCH update with a stored provider the deployment no longer lists', () => {
    const STORED_SETTINGS = { credential_provider: 'ooru', credential_template: 'seeker-v1' };

    /** Creates a config naming `ooru`, then empties the provider list. */
    async function storedWithProvider() {
      const record = await created({ settings: STORED_SETTINGS });
      config.CREDENTIAL_PROVIDERS = [];
      return record;
    }

    it('changes the name and keeps the provider and template', async () => {
      const record = await storedWithProvider();

      const res = await update(record.config_id, { name: 'Renamed' }, '"1"');

      expect(res.statusCode).toBe(200);
      expect(recordOf(res)).toMatchObject({ name: 'Renamed', settings: STORED_SETTINGS });
      const read = await get(`${BASE}/read/${record.config_id}`);
      expect(recordOf(read).settings).toEqual(STORED_SETTINGS);
    });

    it('changes the attributes and keeps the provider', async () => {
      const record = await storedWithProvider();

      const res = await update(
        record.config_id,
        { attributes: [{ key: 'name', required: true }] },
        '"1"',
      );

      expect(res.statusCode).toBe(200);
      expect(recordOf(res).settings).toEqual(STORED_SETTINGS);
    });

    it('still checks the attributes of a patch without settings', async () => {
      const record = await storedWithProvider();

      const res = await update(
        record.config_id,
        { attributes: [{ key: 'no_such_key', required: true }] },
        '"1"',
      );

      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors?.[0]).toMatchObject({
        pointer: '/attributes/0/key',
        code: 'unknown_attribute',
      });
    });

    it('refuses settings that send the stored provider again', async () => {
      const record = await storedWithProvider();

      const res = await update(
        record.config_id,
        { settings: { credential_provider: 'ooru' } },
        '"1"',
      );

      expect(res.statusCode).toBe(400);
      expect(problemOf(res).errors).toEqual([
        expect.objectContaining({
          pointer: '/settings/credential_provider',
          code: 'unknown_credential_provider',
        }),
      ]);
    });

    it('changes the template and keeps the stored provider unchecked', async () => {
      const record = await storedWithProvider();

      const res = await update(
        record.config_id,
        { settings: { credential_template: 'seeker-v2' } },
        '"1"',
      );

      expect(res.statusCode).toBe(200);
      expect(recordOf(res).settings).toEqual({
        credential_provider: 'ooru',
        credential_template: 'seeker-v2',
      });
    });

    it('removes the provider when the patch sends it as null', async () => {
      const record = await storedWithProvider();

      const res = await update(
        record.config_id,
        { settings: { credential_provider: null } },
        '"1"',
      );

      expect(res.statusCode).toBe(200);
      expect(recordOf(res).settings).toEqual({ credential_template: 'seeker-v1' });
    });
  });

  describe('POST retire', () => {
    it('answers 200 with the retired record and ETag', async () => {
      const record = await created();
      const res = await retire(record.config_id, '"1"');
      expect(res.statusCode).toBe(200);
      expect(res.headers.etag).toBe('"2"');
      const retired = recordOf(res);
      expect(retired).toMatchObject({ status: 'retired', version: 2, updated_by: NA });
      expect(retired.retired_at).not.toBeNull();
      const stored = await store.read(record.config_id);
      expect(stored.ok && stored.value?.retiredBy).toBe(NA);
    });

    it('answers 200 with the same record when retired twice', async () => {
      const record = await created();
      const first = await retire(record.config_id, '"1"');
      const again = await retire(record.config_id, '"2"');
      const stale = await retire(record.config_id, '"1"');
      expect(again.statusCode).toBe(200);
      expect(again.json()).toEqual(first.json());
      expect(again.headers.etag).toBe('"2"');
      expect(stale.statusCode).toBe(200);
    });

    it('answers 428 without If-Match', async () => {
      const record = await created();
      const res = await retire(record.config_id);
      expect(res.statusCode).toBe(428);
      expect(problemOf(res).code).toBe('precondition_required');
    });

    it('answers 412 when If-Match is not the stored version', async () => {
      const record = await created();
      const res = await retire(record.config_id, '"5"');
      expect(res.statusCode).toBe(412);
      expect(problemOf(res).code).toBe('precondition_failed');
    });

    it('answers 404 for an id no config has', async () => {
      const res = await retire(MISSING_ID, '"1"');
      expect(res.statusCode).toBe(404);
      expect(problemOf(res).code).toBe('verification_config_not_found');
    });

    it('frees the scope for a new config', async () => {
      const record = await created();
      await retire(record.config_id, '"1"');
      const next = await created();
      expect(next.config_id).not.toBe(record.config_id);
      expect(next.version).toBe(1);
      const all = VerificationConfigListResponseSchema.parse(
        (await get(`${BASE}/list?status=all`)).json(),
      );
      expect(all.data.map((r) => r.status).sort()).toEqual(['active', 'retired']);
    });

    it('answers 503 when the store is unavailable', async () => {
      const record = await created();
      vi.spyOn(store, 'retire').mockResolvedValue(storeDown);
      expect((await retire(record.config_id, '"1"')).statusCode).toBe(503);
    });
  });

  describe('when the cache clear fails after a write', () => {
    /** Redis calls kept in a map. Adding to the generation always fails. */
    const failingClear = (): VerificationConfigCacheClient => {
      const values = new Map<string, string>();
      return {
        get: async (key) => values.get(key) ?? null,
        set: async (key, value) => {
          values.set(key, value);
        },
        setIfAbsent: async (key, value) => {
          if (!values.has(key)) values.set(key, value);
        },
        incr: async () => {
          throw new Error('redis down');
        },
      };
    };

    /** Puts the caching store in front of the fake, with a quiet logger. */
    function useCache(): void {
      const cached = new CachedVerificationConfigStore(store, failingClear(), {
        ttlSeconds: 300,
        timeoutMs: 250,
        log: { warn: () => undefined, error: () => undefined },
      });
      _setVerificationConfigStore(cached);
    }

    it('read and list return the current version, and a save with that ETag succeeds', async () => {
      useCache();
      const record = await created();
      const readUrl = `${BASE}/read/${record.config_id}`;
      const listUrl = `${BASE}/list?config_type=vc&profile_type=seeker&schema_version=profile_1.0`;
      // The console loads the config, then saves it; the clear after the save fails.
      expect((await get(readUrl)).headers.etag).toBe('"1"');
      expect((await get(listUrl)).statusCode).toBe(200);
      expect((await update(record.config_id, { name: 'First' }, '"1"')).statusCode).toBe(200);

      const read = await get(readUrl);
      const listed = VerificationConfigListResponseSchema.parse((await get(listUrl)).json());

      expect(read.headers.etag).toBe('"2"');
      expect(recordOf(read)).toMatchObject({ name: 'First', version: 2 });
      expect(listed.data[0]).toMatchObject({ name: 'First', version: 2 });
      const saved = await update(record.config_id, { name: 'Second' }, read.headers.etag);
      expect(saved.statusCode).toBe(200);
      expect(saved.headers.etag).toBe('"3"');
      const reread = await get(readUrl);
      expect(reread.headers.etag).toBe('"3"');
      const retired = await retire(record.config_id, reread.headers.etag);
      expect(retired.statusCode).toBe(200);
      expect(recordOf(retired)).toMatchObject({ status: 'retired', version: 4 });
    });

    it('the lookup of the active config is still served from the cache', async () => {
      useCache();
      const record = await created();
      const lookups = vi.spyOn(store, 'findActive');

      await findActiveVerificationConfig('vc', 'seeker', 'profile_1.0');
      const second = await findActiveVerificationConfig('vc', 'seeker', 'profile_1.0');

      expect(second.ok && second.value?.id).toBe(record.config_id);
      expect(lookups).toHaveBeenCalledTimes(1);
    });
  });

  describe('logs', () => {
    it('logs create, update and retire with ids and scope, without content', async () => {
      const lines: Record<string, unknown>[] = [];
      const LineSchema = z.record(z.string(), z.unknown());
      app.addHook('preHandler', async (req) => {
        vi.spyOn(req.log, 'info').mockImplementation((fields: unknown) => {
          const line = LineSchema.safeParse(fields);
          if (line.success) lines.push(line.data);
        });
      });
      const record = await created({ settings: { credential_template: 'secret-template' } });
      await update(record.config_id, { name: 'Renamed config' }, '"1"');
      await retire(record.config_id, '"2"');

      const ours = lines.filter((line) =>
        String(line.operation).startsWith('console.verificationConfig.'),
      );
      expect(ours.map((line) => line.operation)).toEqual([
        'console.verificationConfig.create',
        'console.verificationConfig.update',
        'console.verificationConfig.retire',
      ]);
      for (const line of ours) {
        expect(line).toMatchObject({
          status: 'success',
          config_id: record.config_id,
          config_type: 'vc',
          profile_type: 'seeker',
          schema_version: 'profile_1.0',
          actor_id: NA,
        });
        const text = JSON.stringify(line);
        expect(text).not.toContain('secret-template');
        expect(text).not.toContain('Renamed config');
        expect(text).not.toContain('location');
      }
    });
  });
});
