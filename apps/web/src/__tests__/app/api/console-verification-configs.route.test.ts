import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';

vi.mock('@/lib/upstream-client', () => ({ callApi: vi.fn() }));

import { POST as create } from '@/app/api/console/instance/verification/configs/create/route';
import { PATCH as update } from '@/app/api/console/instance/verification/configs/update/[id]/route';
import { POST as retire } from '@/app/api/console/instance/verification/configs/retire/[id]/route';
import { callApi } from '@/lib/upstream-client';

const ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a';
const BASE = 'http://portal.test/api/console/instance/verification/configs';
const same = { 'content-type': 'application/json', origin: 'http://portal.test' };
const cross = { 'content-type': 'application/json', origin: 'https://evil.test' };

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const request = (
  path: string,
  method: 'POST' | 'PATCH',
  headers: Record<string, string>,
  body: unknown,
) => new NextRequest(`${BASE}/${path}`, { method, headers, body: JSON.stringify(body) });

const withId = (id: string) => ({ params: Promise.resolve({ id }) });

const BODY = {
  config_type: 'vc',
  profile_type: 'seeker',
  schema_version: 'profile_1.0',
  name: 'Seeker credential',
  attributes: [{ key: 'name', required: true }],
};

beforeEach(() => {
  vi.clearAllMocks();
  delete process.env.PUBLIC_PORTAL_URL;
});

describe('POST /api/console/instance/verification/configs/create', () => {
  it('forwards the body and the idempotency key, and passes the 201 through', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ config_id: ID }, 201));
    const res = await create(
      request('create', 'POST', { ...same, 'idempotency-key': 'key-1' }, BODY),
    );
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ config_id: ID });
    expect(callApi).toHaveBeenCalledWith('/v1/instance/verification/configs/create', {
      method: 'POST',
      body: BODY,
      headers: { 'Idempotency-Key': 'key-1' },
    });
  });

  it('passes a problem body through unchanged', async () => {
    const problem = {
      code: 'schema_validation',
      errors: [{ pointer: '/attributes/0/key', code: 'unknown_attribute' }],
    };
    vi.mocked(callApi).mockResolvedValue(json(problem, 400));
    const res = await create(request('create', 'POST', same, BODY));
    expect(res.status).toBe(400);
    expect(await res.json()).toEqual(problem);
  });

  it('refuses a cross-site request without calling the API', async () => {
    const res = await create(request('create', 'POST', cross, BODY));
    expect(res.status).toBe(403);
    expect(callApi).not.toHaveBeenCalled();
  });
});

describe('PATCH /api/console/instance/verification/configs/update/:id', () => {
  it('forwards the body with If-Match', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ config_id: ID }));
    const res = await update(
      request(`update/${ID}`, 'PATCH', { ...same, 'if-match': '"3"' }, { name: 'New' }),
      withId(ID),
    );
    expect(res.status).toBe(200);
    expect(callApi).toHaveBeenCalledWith(`/v1/instance/verification/configs/update/${ID}`, {
      method: 'PATCH',
      body: { name: 'New' },
      headers: { 'If-Match': '"3"' },
    });
  });

  it('passes a 412 through unchanged', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ code: 'precondition_failed' }, 412));
    const res = await update(
      request(`update/${ID}`, 'PATCH', { ...same, 'if-match': '"1"' }, { name: 'New' }),
      withId(ID),
    );
    expect(res.status).toBe(412);
    expect(await res.json()).toEqual({ code: 'precondition_failed' });
  });

  it('answers 404 for an id that is not a UUID without calling the API', async () => {
    const res = await update(
      request('update/x', 'PATCH', same, { name: 'New' }),
      withId('..%2Fadmin'),
    );
    expect(res.status).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses a cross-site request without calling the API', async () => {
    const res = await update(request(`update/${ID}`, 'PATCH', cross, {}), withId(ID));
    expect(res.status).toBe(403);
    expect(callApi).not.toHaveBeenCalled();
  });
});

describe('POST /api/console/instance/verification/configs/retire/:id', () => {
  it('sends If-Match and no body', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ config_id: ID, status: 'retired' }));
    const res = await retire(
      request(`retire/${ID}`, 'POST', { ...same, 'if-match': '"3"' }, {}),
      withId(ID),
    );
    expect(res.status).toBe(200);
    expect(callApi).toHaveBeenCalledWith(`/v1/instance/verification/configs/retire/${ID}`, {
      method: 'POST',
      headers: { 'If-Match': '"3"' },
    });
  });

  it('passes a 428 through when If-Match is missing', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ code: 'precondition_required' }, 428));
    const res = await retire(request(`retire/${ID}`, 'POST', same, {}), withId(ID));
    expect(res.status).toBe(428);
    expect(callApi).toHaveBeenCalledWith(`/v1/instance/verification/configs/retire/${ID}`, {
      method: 'POST',
    });
  });

  it('answers 404 for an id that is not a UUID without calling the API', async () => {
    const res = await retire(request('retire/x', 'POST', same, {}), withId('not-a-uuid'));
    expect(res.status).toBe(404);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('refuses a cross-site request without calling the API', async () => {
    const res = await retire(request(`retire/${ID}`, 'POST', cross, {}), withId(ID));
    expect(res.status).toBe(403);
    expect(callApi).not.toHaveBeenCalled();
  });

  it('answers 503 when the API cannot be reached', async () => {
    vi.mocked(callApi).mockRejectedValue(new Error('socket hang up'));
    const res = await retire(request(`retire/${ID}`, 'POST', same, {}), withId(ID));
    expect(res.status).toBe(503);
  });
});
