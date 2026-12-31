/**
 * Tests for the `labels` and `locale` keys on the public resolve endpoint
 * (signals-dpg#809): the form's network text in the visitor's language.
 *
 *   GET /public/v1/aggregators/:org/links/:slug
 */
import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../services/user-store/index.js';
import { _setNetworkConfig } from '../services/network-config.js';
import { _setDbClients } from '../db/client.js';
import {
  _setRegistrationLinksStore,
  RegistrationLinksStoreBase,
  type RegistrationLink,
  type StoreResult,
} from '../services/registration-links-store/index.js';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';

const { consumeMock } = vi.hoisted(() => ({
  consumeMock: vi.fn().mockResolvedValue({ allowed: true, count: 1, retryAfterSeconds: 0 }),
}));
vi.mock('../services/rate-limiter/index.js', () => ({ consume: consumeMock }));

const AGG_ID = '11111111-1111-1111-1111-111111111111';
const ORG_SLUG = 'acme';

/** Store serving a fixed set of links keyed by slug. */
class LinksStore extends RegistrationLinksStoreBase {
  constructor(private readonly links: Record<string, RegistrationLink>) {
    super();
  }
  async findByOrgAndSlug(
    orgSlug: string,
    slug: string,
  ): Promise<StoreResult<RegistrationLink | null>> {
    if (orgSlug !== ORG_SLUG) return { ok: true, value: null };
    return { ok: true, value: this.links[slug] ?? null };
  }
  async create(): Promise<StoreResult<RegistrationLink>> {
    return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'stub' } };
  }
  async findById(): Promise<StoreResult<RegistrationLink | null>> {
    return { ok: true, value: null };
  }
  async findBySlug(): Promise<StoreResult<RegistrationLink | null>> {
    return { ok: true, value: null };
  }
  async updateDraft(): Promise<StoreResult<RegistrationLink>> {
    return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'stub' } };
  }
  async list(): Promise<StoreResult<{ rows: RegistrationLink[]; total: number }>> {
    return { ok: true, value: { rows: [], total: 0 } };
  }
  async updateStatus(): Promise<StoreResult<RegistrationLink>> {
    return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'stub' } };
  }
}

function link(id: string, slug: string, registrationMode: string): RegistrationLink {
  return {
    id,
    slug,
    registrationMode,
    userId: AGG_ID,
    orgId: 'org-1',
    domain: 'seeker',
    context: {},
    voiceBotKey: null,
    qrObjectKey: null,
    status: 'live',
    expiresAt: null,
    createdBy: 'system',
    createdAt: new Date('2026-01-01'),
    updatedAt: new Date('2026-01-01'),
  };
}

const LINKS: Record<string, RegistrationLink> = {
  form: link('22222222-2222-2222-2222-222222222221', 'form', 'form'),
  voice: link('22222222-2222-2222-2222-222222222222', 'voice', 'voice'),
};

const SCHEMA = { properties: { gender: { type: 'string', title: 'Gender', enum: ['Male'] } } };

/** Blue-dot config whose seeker form has English and Hindi labels. */
function configWithLabels(): ResolvedNetworkConfig {
  const base = buildBlueDotConfig();
  const seekerLabels = (title: string, male: string) => ({
    schemas: { 'seeker/profile_1.0': { properties: { gender: { title, enum: { Male: male } } } } },
  });
  return {
    ...base,
    domains: { ...base.domains, seeker: { ...base.domains['seeker']!, schema: SCHEMA } },
    labels: { en: seekerLabels('Gender', 'Male'), hi: seekerLabels('लिंग', 'पुरुष') },
  };
}

let app: FastifyInstance | undefined;

async function bootApp(cfg: ResolvedNetworkConfig): Promise<FastifyInstance> {
  process.env.SIGNALSTACK_BASE_URL = 'http://stub-signalstack';
  process.env.SIGNALSTACK_ADMIN_KEY = 'stub-key';
  process.env.SIGNALSTACK_ACTING_ORG_ID = 'org_platform';
  process.env.SIGNALSTACK_ITEM_NETWORK = 'blue_dot';
  _setNetworkConfig(cfg);
  const users = new UserStoreFake();
  users.seed([buildCoordinator({ id: AGG_ID, orgSlug: ORG_SLUG, name: 'Acme', status: 'active' })]);
  _setUserStore(users);
  _setRegistrationLinksStore(new LinksStore(LINKS));
  _setDbClients(null, null);
  return buildApp();
}

afterEach(async () => {
  await app?.close();
  app = undefined;
  _setUserStore(null);
  _setRegistrationLinksStore(null);
  _setNetworkConfig(null);
  _setDbClients(null, null);
});

async function resolve(slug: string, acceptLanguage?: string) {
  const r = await app!.inject({
    method: 'GET',
    url: `/public/v1/aggregators/${ORG_SLUG}/links/${slug}`,
    ...(acceptLanguage ? { headers: { 'accept-language': acceptLanguage } } : {}),
  });
  expect(r.statusCode).toBe(200);
  return r;
}

describe('GET /public/v1/aggregators/:org/links/:slug labels', () => {
  it('returns the form text in the Accept-Language language, with the schema unchanged', async () => {
    app = await bootApp(configWithLabels());
    const r = await resolve('form', 'hi-IN,en;q=0.5');
    const body = r.json();
    expect(body.locale).toBe('hi');
    expect(body.labels).toEqual({
      properties: { gender: { title: 'लिंग', enum: { Male: 'पुरुष' } } },
    });
    expect(body.schema).toEqual(SCHEMA);
    expect(r.headers['vary']).toContain('Accept-Language');
  });

  it("falls back to the network's own language, sending no labels, for a language without labels or no header", async () => {
    app = await bootApp(configWithLabels());
    for (const header of ['mr', 'en-GB,en;q=0.9,hi;q=0.5', undefined]) {
      const body = (await resolve('form', header)).json();
      expect(body.locale).toBe('en');
      expect(body.labels).toBeNull();
    }
  });

  it('falls back to a network written in Hindi, and translates to English', async () => {
    const cfg = configWithLabels();
    app = await bootApp({
      ...cfg,
      labelsDefaultLocale: 'hi',
      labels: { hi: cfg.labels!['hi']!, en: cfg.labels!['en']! },
    });
    expect((await resolve('form', 'fr')).json()).toMatchObject({ locale: 'hi', labels: null });
    const en = (await resolve('form', 'en')).json();
    expect(en.locale).toBe('en');
    expect(en.labels.properties.gender.title).toBe('Gender');
  });

  it('sends no labels for an account-only link', async () => {
    app = await bootApp(configWithLabels());
    const body = (await resolve('voice', 'hi')).json();
    expect(body.schema).toBeNull();
    expect(body.labels).toBeNull();
  });

  it('sends null labels when the config has none', async () => {
    app = await bootApp(buildBlueDotConfig());
    const body = (await resolve('form', 'hi')).json();
    expect(body.locale).toBe('en');
    expect(body.labels).toBeNull();
  });
});
