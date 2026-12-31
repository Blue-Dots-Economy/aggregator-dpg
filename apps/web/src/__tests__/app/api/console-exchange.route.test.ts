import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/upstream-client', () => ({ callApi: vi.fn() }));
vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/features.server', () => ({ exchangeEnabled: vi.fn() }));

import { POST as preview } from '@/app/api/console/exchange/preview/route';
import { POST as connect } from '@/app/api/console/exchange/exchanges/route';
import { DELETE as remove } from '@/app/api/console/exchange/exchanges/[id]/route';
import { POST as suspend } from '@/app/api/console/exchange/exchanges/[id]/suspend/route';
import { POST as resume } from '@/app/api/console/exchange/exchanges/[id]/resume/route';
import { POST as sync } from '@/app/api/console/exchange/exchanges/[id]/sync/route';
import { POST as resumePack } from '@/app/api/console/exchange/exchanges/[id]/packs/resume/route';
import { PUT as mappings } from '@/app/api/console/exchange/exchanges/[id]/mappings/route';
import { POST as publishSelf } from '@/app/api/console/exchange/self/publish/route';
import { POST as checkMapping } from '@/app/api/console/exchange/mappings/check/route';
import { POST as testMapping } from '@/app/api/console/exchange/mappings/test/route';
import { GET as getMapping } from '@/app/api/console/exchange/exchanges/[id]/mapping/route';
import { GET as getSchema } from '@/app/api/console/exchange/schemas/route';
import { POST as approve } from '@/app/api/console/exchange/requests/[requestId]/approve/route';
import { POST as reject } from '@/app/api/console/exchange/requests/[requestId]/reject/route';
import { POST as resend } from '@/app/api/console/exchange/requests/[requestId]/resend/route';
import { GET as getRequestMapping } from '@/app/api/console/exchange/requests/[requestId]/mapping/route';
import { PUT as requestMappings } from '@/app/api/console/exchange/requests/[requestId]/mappings/route';
import { POST as withdraw } from '@/app/api/console/exchange/requests/[requestId]/withdraw/route';
import { callApi } from '@/lib/upstream-client';
import { getConsoleActor } from '@/lib/console-actor';
import { exchangeEnabled } from '@/lib/features.server';

const same = { 'content-type': 'application/json', origin: 'http://portal.test' };
const ok = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
const req = (method: string, body = '{}', headers: Record<string, string> = same) =>
  new NextRequest('http://portal.test/api/console/exchange/x', { method, headers, body });
const RID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const actor = (capabilities: string[] | null) =>
  ({
    ok: true,
    me: { kind: 'admin', capabilities, orgs: [], is_network_admin: true, user: {} },
  }) as unknown as Awaited<ReturnType<typeof getConsoleActor>>;

describe('console exchange BFF routes', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PUBLIC_PORTAL_URL;
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
    vi.mocked(callApi).mockImplementation(async () => ok({ ok: true }));
  });

  it('forwards each route to its API path with the body', async () => {
    const p = (id: string) => ({ params: Promise.resolve({ id }) });
    const r = (requestId: string) => ({ params: Promise.resolve({ requestId }) });
    await preview(req('POST', '{"domain":"b.example.org"}'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/preview', {
      method: 'POST',
      body: { domain: 'b.example.org' },
    });
    await connect(req('POST', '{"domain":"b.example.org","schemaPacks":["p"],"mappings":[]}'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges', {
      method: 'POST',
      body: { domain: 'b.example.org', schemaPacks: ['p'], mappings: [] },
    });
    await suspend(req('POST'), p('b.example.org'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org/suspend', {
      method: 'POST',
      body: {},
    });
    await sync(req('POST'), p('b.example.org'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org/sync', {
      method: 'POST',
      body: {},
    });
    await resumePack(
      req('POST', '{"schemaPack":"https://b.example.org/p.yaml"}'),
      p('b.example.org'),
    );
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org/packs/resume', {
      method: 'POST',
      body: { schemaPack: 'https://b.example.org/p.yaml' },
    });
    await resume(req('POST'), p('b.example.org:8443'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org%3A8443/resume', {
      method: 'POST',
      body: {},
    });
    await mappings(req('PUT', '{"mappings":[]}'), p('b.example.org'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org/mappings', {
      method: 'PUT',
      body: { mappings: [] },
    });
    await remove(req('DELETE'), p('b.example.org'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/exchanges/b.example.org', {
      method: 'DELETE',
      body: {},
    });
    await publishSelf(req('POST', '{"projectionTtl":3600}'));
    expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/self/publish', {
      method: 'POST',
      body: { projectionTtl: 3600 },
    });
    await approve(req('POST', '{"schemaPacks":["p"]}'), r(RID));
    expect(callApi).toHaveBeenLastCalledWith(`/v1/exchange/requests/${RID}/approve`, {
      method: 'POST',
      body: { schemaPacks: ['p'] },
    });
    await reject(req('POST'), r(RID));
    expect(callApi).toHaveBeenLastCalledWith(`/v1/exchange/requests/${RID}/reject`, {
      method: 'POST',
      body: {},
    });
    await resend(req('POST'), r(RID));
    expect(callApi).toHaveBeenLastCalledWith(`/v1/exchange/requests/${RID}/resend`, {
      method: 'POST',
      body: {},
    });
    await requestMappings(req('PUT', '{"mappings":[]}'), r(RID));
    expect(callApi).toHaveBeenLastCalledWith(`/v1/exchange/requests/${RID}/mappings`, {
      method: 'PUT',
      body: { mappings: [] },
    });
    await withdraw(req('POST'), r(RID));
    expect(callApi).toHaveBeenLastCalledWith(`/v1/exchange/requests/${RID}/withdraw`, {
      method: 'POST',
      body: {},
    });
  });

  it('refuses a caller without the capability, without calling the API', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['org.manage']));
    expect((await preview(req('POST'))).status).toBe(404);
    expect((await connect(req('POST'))).status).toBe(404);
    expect((await publishSelf(req('POST', '{"projectionTtl":60}'))).status).toBe(404);
    expect(
      (await withdraw(req('POST'), { params: Promise.resolve({ requestId: RID }) })).status,
    ).toBe(404);
    expect(
      (await requestMappings(req('PUT'), { params: Promise.resolve({ requestId: RID }) })).status,
    ).toBe(404);
    expect(
      (await approve(req('POST'), { params: Promise.resolve({ requestId: RID }) })).status,
    ).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses everyone when the Exchange feature is off', async () => {
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
    expect((await preview(req('POST'))).status).toBe(404);
    expect((await publishSelf(req('POST', '{}'))).status).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses a caller whose console actor is not available', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: false, reason: 'no_session' });
    expect((await preview(req('POST'))).status).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('lets everyone through the capability check when access control is off', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(null));
    expect((await preview(req('POST'))).status).toBe(200);
  });

  it('answers 404 for a malformed id without calling the API', async () => {
    const bad = (id: string) => ({ params: Promise.resolve({ id }) });
    expect((await suspend(req('POST'), bad('../x'))).status).toBe(404);
    expect((await sync(req('POST'), bad('../x'))).status).toBe(404);
    expect((await remove(req('DELETE'), bad('a/b'))).status).toBe(404);
    expect((await mappings(req('PUT'), bad(''))).status).toBe(404);
    expect(
      (await resend(req('POST'), { params: Promise.resolve({ requestId: 'nope' }) })).status,
    ).toBe(404);
    expect(
      (await withdraw(req('POST'), { params: Promise.resolve({ requestId: 'nope' }) })).status,
    ).toBe(404);
    expect(
      (await requestMappings(req('PUT'), { params: Promise.resolve({ requestId: 'nope' }) }))
        .status,
    ).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses a cross-site request', async () => {
    const cross = { 'content-type': 'application/json', origin: 'https://evil.test' };
    const res = await connect(req('POST', '{}', cross));
    expect(res.status).toBe(403);
    expect((await publishSelf(req('POST', '{}', cross))).status).toBe(403);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('passes an API error with its message through', async () => {
    vi.mocked(callApi).mockResolvedValue(
      ok({ error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', message: 'adapter down' } }, 502),
    );
    const res = await preview(req('POST', '{"domain":"x.org"}'));
    expect(res.status).toBe(502);
    await expect(res.json()).resolves.toEqual({
      error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', message: 'adapter down' },
    });
  });

  it('answers 503 when the API cannot be reached', async () => {
    vi.mocked(callApi).mockRejectedValue(new Error('ECONNREFUSED'));
    expect((await preview(req('POST', '{"domain":"x.org"}'))).status).toBe(503);
  });

  describe('mapping editor routes', () => {
    const get = (url: string) => new NextRequest(`http://portal.test${url}`, { method: 'GET' });
    const p = (id: string) => ({ params: Promise.resolve({ id }) });
    const PACK = 'https://b.example.org/schemas/n/d/profile_1.0/attributes.yaml';

    it('forwards check and test with their bodies', async () => {
      await checkMapping(req('POST', '{"content":"a: 1"}'));
      expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/mappings/check', {
        method: 'POST',
        body: { content: 'a: 1' },
      });
      const body = { exchangeId: 'b.example.org', schemaPack: 'p', mapTo: 'q', content: 'a: 1' };
      await testMapping(req('POST', JSON.stringify(body)));
      expect(callApi).toHaveBeenLastCalledWith('/v1/exchange/mappings/test', {
        method: 'POST',
        body,
      });
    });

    it('reads a mapping with its pack as the query', async () => {
      const res = await getMapping(
        get(
          `/api/console/exchange/exchanges/b.example.org/mapping?schemaPack=${encodeURIComponent(PACK)}&x=1`,
        ),
        p('b.example.org'),
      );
      expect(res.status).toBe(200);
      expect(callApi).toHaveBeenLastCalledWith(
        `/v1/exchange/exchanges/b.example.org/mapping?schemaPack=${encodeURIComponent(PACK)}`,
        { method: 'GET' },
      );
    });

    it('reads a request mapping with its pack as the query, and refuses a bad id', async () => {
      const r = (requestId: string) => ({ params: Promise.resolve({ requestId }) });
      const res = await getRequestMapping(
        get(
          `/api/console/exchange/requests/${RID}/mapping?schemaPack=${encodeURIComponent(PACK)}&x=1`,
        ),
        r(RID),
      );
      expect(res.status).toBe(200);
      expect(callApi).toHaveBeenLastCalledWith(
        `/v1/exchange/requests/${RID}/mapping?schemaPack=${encodeURIComponent(PACK)}`,
        { method: 'GET' },
      );
      callApi.mockClear();
      const bad = await getRequestMapping(
        get(`/api/console/exchange/requests/x/mapping?schemaPack=${encodeURIComponent(PACK)}`),
        r('x'),
      );
      expect(bad.status).toBe(404);
      expect(callApi).not.toHaveBeenCalled();
    });

    it('reads a schema with its pack as the query', async () => {
      await getSchema(get(`/api/console/exchange/schemas?pack=${encodeURIComponent(PACK)}`));
      expect(callApi).toHaveBeenLastCalledWith(
        `/v1/exchange/schemas?pack=${encodeURIComponent(PACK)}`,
        { method: 'GET' },
      );
    });

    it('refuses a read with no pack, or a malformed id, without calling the API', async () => {
      expect((await getSchema(get('/api/console/exchange/schemas'))).status).toBe(400);
      expect(
        (await getMapping(get('/api/console/exchange/exchanges/x/mapping'), p('x'))).status,
      ).toBe(400);
      expect(
        (await getMapping(get('/api/console/exchange/exchanges/a/mapping?schemaPack=p'), p('a/b')))
          .status,
      ).toBe(404);
      expect(callApi).not.toHaveBeenCalled();
    });

    it('refuses a caller without the capability, and when the feature is off', async () => {
      vi.mocked(getConsoleActor).mockResolvedValue(actor(['org.manage']));
      expect((await checkMapping(req('POST', '{}'))).status).toBe(404);
      expect((await testMapping(req('POST', '{}'))).status).toBe(404);
      expect((await getSchema(get('/api/console/exchange/schemas?pack=p'))).status).toBe(404);
      expect(
        (await getMapping(get('/api/console/exchange/exchanges/a/mapping?schemaPack=p'), p('a')))
          .status,
      ).toBe(404);
      vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
      vi.mocked(exchangeEnabled).mockResolvedValue(false);
      expect((await getSchema(get('/api/console/exchange/schemas?pack=p'))).status).toBe(404);
      expect(callApi).not.toHaveBeenCalled();
    });

    it('refuses a cross-site check or test', async () => {
      const cross = { 'content-type': 'application/json', origin: 'https://evil.test' };
      expect((await checkMapping(req('POST', '{}', cross))).status).toBe(403);
      expect((await testMapping(req('POST', '{}', cross))).status).toBe(403);
      expect(callApi).not.toHaveBeenCalled();
    });

    it('passes the API error body, with its field errors, through', async () => {
      const error = {
        code: 'EXCHANGE_MAPPING_INVALID',
        fields: { errors: [{ message: 'bad', line: 2 }] },
      };
      vi.mocked(callApi).mockResolvedValue(ok({ error }, 400));
      const res = await testMapping(req('POST', '{"content":"x"}'));
      expect(res.status).toBe(400);
      await expect(res.json()).resolves.toEqual({ error });
    });

    it('answers 503 when the API cannot be reached on a read', async () => {
      vi.mocked(callApi).mockRejectedValue(new Error('ECONNREFUSED'));
      expect((await getSchema(get('/api/console/exchange/schemas?pack=p'))).status).toBe(503);
    });
  });
});
