// Env must be set before any import that pulls in `config` (parsed once at
// first import). Mirrors the campaign-voice.test.ts convention.
process.env.SIGNALSTACK_BASE_URL = 'http://signals.local';
process.env.SIGNALSTACK_ADMIN_KEY = 'k';
process.env.SIGNALSTACK_ACTING_ORG_ID = 'org_network';

/**
 * Network-admin campaigns on the campaign routes (#1269).
 *
 * The network admin is a campaign-manager login with no `aggregator_id` that
 * holds the `network_admin` realm role. Their voice and email jobs act as the
 * network's Signals org (`SIGNALSTACK_ACTING_ORG_ID`) and are filed under
 * `CAMPAIGN_NETWORK_AGGREGATOR_ID`; export is refused because it hands
 * personal data to the caller. Each refusal pins its `fields.reason`, which
 * Campaign Manager reads.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import {
  AggregatorStoreFake,
  buildAggregator,
  _setAggregatorStore,
} from '../services/aggregator-store/index.js';
import {
  InMemoryCampaignJobStore,
  _setCampaignJobStore,
  type CreateJobInput,
} from '../services/campaign-job-store/index.js';

/** Records every job the route creates, so tests can see who it was filed under. */
class RecordingCampaignJobStore extends InMemoryCampaignJobStore {
  created: CreateJobInput[] = [];

  override async createJob(
    input: CreateJobInput,
  ): ReturnType<InMemoryCampaignJobStore['createJob']> {
    this.created.push(input);
    return super.createJob(input);
  }
}

const { enqueueCampaignProcessMock } = vi.hoisted(() => ({
  enqueueCampaignProcessMock: vi.fn(),
}));
vi.mock('../services/campaign-process-queue/index.js', () => ({
  enqueueCampaignProcess: enqueueCampaignProcessMock,
}));

const { consumeMock } = vi.hoisted(() => ({ consumeMock: vi.fn() }));
vi.mock('../services/rate-limiter/index.js', () => ({
  consume: consumeMock,
}));

const VALID_UUID = '11111111-1111-1111-1111-111111111111';
const NETWORK_AGGREGATOR_ID = 'agg-network';

const NETWORK_ADMIN = {
  sub: 'admin-uuid',
  azp: 'campaign-manager',
  preferred_username: 'admin@network.example',
  email: 'admin@network.example',
  realm_access: { roles: ['network_admin', 'default-roles-bluedots'] },
};

const TOKENS: Record<string, Record<string, unknown>> = {
  admin: NETWORK_ADMIN,
  'second-admin': {
    ...NETWORK_ADMIN,
    sub: 'second-admin-uuid',
    preferred_username: 'second@team.example',
    email: 'second@team.example',
  },
  'admin-no-email': { ...NETWORK_ADMIN, email: undefined },
  'no-role': { ...NETWORK_ADMIN, realm_access: { roles: ['default-roles-bluedots'] } },
  'no-realm-access': { sub: 'x', azp: 'campaign-manager', email: 'x@example.org' },
  'system-with-role': {
    ...NETWORK_ADMIN,
    sub: 'sa-uuid',
    preferred_username: 'service-account-campaign-manager',
  },
  coordinator: {
    sub: 'coord-uuid',
    azp: 'campaign-manager',
    aggregator_id: 'agg-1',
    signalstack_org_id: 'org_coordinator',
    email: 'coordinator@org.example',
  },
  // A coordinator who was also given the role must stay org-scoped.
  'coordinator-with-role': {
    sub: 'coord-uuid',
    azp: 'campaign-manager',
    aggregator_id: 'agg-1',
    signalstack_org_id: 'org_coordinator',
    email: 'coordinator@org.example',
    realm_access: { roles: ['network_admin'] },
  },
};

describe('network-admin campaigns', () => {
  let app: FastifyInstance;
  let store: RecordingCampaignJobStore;
  let aggStore: AggregatorStoreFake;

  beforeEach(async () => {
    enqueueCampaignProcessMock.mockReset().mockResolvedValue(undefined);
    consumeMock.mockReset().mockResolvedValue({ allowed: true, count: 1, retryAfterSeconds: 0 });
    process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID = NETWORK_AGGREGATOR_ID;
    process.env.SIGNALSTACK_ACTING_ORG_ID = 'org_network';

    store = new RecordingCampaignJobStore();
    _setCampaignJobStore(store);

    aggStore = new AggregatorStoreFake();
    aggStore.seed([
      buildAggregator({ id: 'agg-1', contactEmail: 'aggregator@org.example', status: 'active' }),
      buildAggregator({ id: NETWORK_AGGREGATOR_ID, contactEmail: '', status: 'active' }),
    ]);
    _setAggregatorStore(aggStore);

    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'aggregator';
    _setAccessTokenVerifier(async (token) => {
      const claims = TOKENS[token];
      if (!claims) throw new Error('invalid');
      return JSON.parse(JSON.stringify(claims)) as Record<string, unknown>;
    });

    app = await buildApp();
  });

  afterEach(async () => {
    await app?.close();
    _setAccessTokenVerifier(null);
    _setAggregatorStore(null);
    _setCampaignJobStore(null);
    delete process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID;
  });

  function post(channel: string, token: string, content: unknown) {
    return app.inject({
      method: 'POST',
      url: `/v1/campaign/${channel}`,
      headers: { authorization: `Bearer ${token}` },
      payload: { item_ids: [VALID_UUID], content } as object,
    });
  }

  const voice = (token: string) =>
    post('voice', token, {
      agent_id: 'agent-123',
      schedule: { timezone: 'Asia/Kolkata', start_time: '09:00', end_time: '18:00', days: [1] },
      max_retries: 0,
      retry_after_hrs: 1,
    });

  it('files a network-admin voice job under the network aggregator, acting as the network org', async () => {
    const res = await voice('admin');

    expect(res.statusCode).toBe(202);
    expect(store.created).toHaveLength(1);
    expect(store.created[0]).toMatchObject({
      aggregatorId: NETWORK_AGGREGATOR_ID,
      signalstackOrgId: 'org_network',
      requestedBy: 'admin@network.example',
      channel: 'voice',
    });
    expect(enqueueCampaignProcessMock).toHaveBeenCalledTimes(1);
  });

  it('accepts a network-admin email campaign', async () => {
    const res = await post('email', 'admin', { subject: 'Hello', body_markdown: 'Hi' });

    expect(res.statusCode).toBe(202);
    expect(store.created[0]).toMatchObject({ signalstackOrgId: 'org_network', channel: 'email' });
  });

  it('refuses a network-admin export with NOT_THROUGH_ROOT', async () => {
    const res = await post('export', 'admin', {});

    expect(res.statusCode).toBe(403);
    expect(res.json().error.fields.reason).toBe('NOT_THROUGH_ROOT');
    expect(store.created).toHaveLength(0);
  });

  it.each([
    ['no-role', 'NOT_NETWORK_ADMIN'],
    ['no-realm-access', 'NOT_NETWORK_ADMIN'],
    ['admin-no-email', 'RECIPIENT_UNRESOLVED'],
    ['system-with-role', 'SYSTEM_TOKEN_NOT_PERMITTED'],
  ])('refuses a %s token with %s', async (token, reason) => {
    const res = await voice(token);

    expect(res.statusCode).toBe(403);
    expect(res.json().error.fields.reason).toBe(reason);
    expect(store.created).toHaveLength(0);
  });

  it('keeps a coordinator who holds the role scoped to their own organisation', async () => {
    const res = await voice('coordinator-with-role');

    expect(res.statusCode).toBe(202);
    expect(store.created[0]).toMatchObject({
      aggregatorId: 'agg-1',
      signalstackOrgId: 'org_coordinator',
    });
  });

  it('leaves the coordinator path unchanged', async () => {
    const res = await voice('coordinator');

    expect(res.statusCode).toBe(202);
    expect(store.created[0]).toMatchObject({
      aggregatorId: 'agg-1',
      signalstackOrgId: 'org_coordinator',
      requestedBy: 'coordinator@org.example',
    });
  });

  it('answers 503 CAMPAIGN_NOT_CONFIGURED when no network aggregator is configured', async () => {
    delete process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID;

    const res = await voice('admin');

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('CAMPAIGN_NOT_CONFIGURED');
  });

  it('answers 503 CAMPAIGN_NOT_CONFIGURED when the acting org is not set', async () => {
    process.env.SIGNALSTACK_ACTING_ORG_ID = ' ';

    const res = await voice('admin');

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('CAMPAIGN_NOT_CONFIGURED');
  });

  it('answers 503 CAMPAIGN_NOT_CONFIGURED when the network aggregator is not active', async () => {
    aggStore.seed([buildAggregator({ id: NETWORK_AGGREGATOR_ID, status: 'inactive' })]);

    const res = await voice('admin');

    expect(res.statusCode).toBe(503);
    expect(res.json().error.code).toBe('CAMPAIGN_NOT_CONFIGURED');
    expect(store.created).toHaveLength(0);
  });

  it('lets a network admin read and list network jobs, but not a coordinator', async () => {
    const jobId = (await voice('admin')).json().job_id as string;
    const get = (token: string, url: string) =>
      app.inject({ method: 'GET', url, headers: { authorization: `Bearer ${token}` } });

    const own = await get('admin', `/v1/campaign/voice/${jobId}`);
    expect(own.statusCode).toBe(200);
    expect(own.json().job_id).toBe(jobId);

    const list = await get('admin', '/v1/campaign/voice');
    expect(list.statusCode).toBe(200);
    expect(list.json().jobs.map((j: { job_id: string }) => j.job_id)).toEqual([jobId]);

    const other = await get('coordinator', `/v1/campaign/voice/${jobId}`);
    expect(other.statusCode).toBe(403);
    expect(other.json().error.code).toBe('CAMPAIGN_JOB_FORBIDDEN');
  });

  it('lets every configured network admin run campaigns, each filed under their own email', async () => {
    const first = await voice('admin');
    const second = await voice('second-admin');

    expect(first.statusCode).toBe(202);
    expect(second.statusCode).toBe(202);
    expect(store.created.map((j) => [j.requestedBy, j.signalstackOrgId])).toEqual([
      ['admin@network.example', 'org_network'],
      ['second@team.example', 'org_network'],
    ]);

    // Both act as the network org, so each sees the other's job.
    const list = await app.inject({
      method: 'GET',
      url: '/v1/campaign/voice',
      headers: { authorization: 'Bearer second-admin' },
    });
    expect(list.statusCode).toBe(200);
    expect(
      list
        .json()
        .jobs.map((j: { job_id: string }) => j.job_id)
        .sort(),
    ).toEqual([first.json().job_id, second.json().job_id].sort());
  });
});
