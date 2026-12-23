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
import { PUT as mappings } from '@/app/api/console/exchange/exchanges/[id]/mappings/route';
import { POST as approve } from '@/app/api/console/exchange/requests/[requestId]/approve/route';
import { POST as reject } from '@/app/api/console/exchange/requests/[requestId]/reject/route';
import { POST as resend } from '@/app/api/console/exchange/requests/[requestId]/resend/route';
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
  });

  it('refuses a caller without the capability, without calling the API', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['org.manage']));
    expect((await preview(req('POST'))).status).toBe(404);
    expect((await connect(req('POST'))).status).toBe(404);
    expect(
      (await approve(req('POST'), { params: Promise.resolve({ requestId: RID }) })).status,
    ).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses everyone when the Exchange feature is off', async () => {
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
    expect((await preview(req('POST'))).status).toBe(404);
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
    expect((await remove(req('DELETE'), bad('a/b'))).status).toBe(404);
    expect((await mappings(req('PUT'), bad(''))).status).toBe(404);
    expect(
      (await resend(req('POST'), { params: Promise.resolve({ requestId: 'nope' }) })).status,
    ).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses a cross-site request', async () => {
    const res = await connect(
      req('POST', '{}', { 'content-type': 'application/json', origin: 'https://evil.test' }),
    );
    expect(res.status).toBe(403);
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
});
