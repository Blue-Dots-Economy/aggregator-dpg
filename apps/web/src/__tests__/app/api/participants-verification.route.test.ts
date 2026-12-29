import { describe, it, expect, vi, afterEach } from 'vitest';

vi.mock('@/lib/upstream-client', () => ({
  callApi: vi.fn(),
}));

import { GET } from '@/app/api/participants/[itemId]/verification/route';
import { POST } from '@/app/api/participants/[itemId]/verify/route';
import { callApi } from '@/lib/upstream-client';

const mockCallApi = vi.mocked(callApi);

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

const params = (itemId: string) => ({ params: Promise.resolve({ itemId }) });

describe('GET /api/participants/[itemId]/verification', () => {
  afterEach(() => vi.clearAllMocks());

  it('proxies to the encoded item path and passes the body through', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(200, { item_id: 'item 1', status: 'pending' }));
    const res = await GET(new Request('http://localhost/x') as never, params('item 1'));
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ item_id: 'item 1', status: 'pending' });
    expect(mockCallApi).toHaveBeenCalledWith('/v1/participants/item%201/verification', {
      method: 'GET',
    });
  });

  it('passes an upstream error status through', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(404, { error: { code: 'NOT_FOUND' } }));
    const res = await GET(new Request('http://localhost/x') as never, params('item-1'));
    expect(res.status).toBe(404);
  });

  it('answers 404 without calling the API for an over-long id', async () => {
    const res = await GET(new Request('http://localhost/x') as never, params('x'.repeat(129)));
    expect(res.status).toBe(404);
    expect(mockCallApi).not.toHaveBeenCalled();
  });

  it('answers a proxy failure when the API call throws', async () => {
    mockCallApi.mockRejectedValue(new Error('boom'));
    const res = await GET(new Request('http://localhost/x') as never, params('item-1'));
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});

describe('POST /api/participants/[itemId]/verify', () => {
  afterEach(() => vi.clearAllMocks());

  const post = (body: string, itemId = 'item-1', headers: Record<string, string> = {}) =>
    POST(
      new Request('http://localhost/x', { method: 'POST', body, headers }) as never,
      params(itemId),
    );

  it('passes the ticks on with the Idempotency-Key and the review_version as If-Match', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(200, { status: 'pending' }));
    await post(JSON.stringify({ verify: ['name'], revoke: [], review_version: 'v1' }), 'item-1', {
      'Idempotency-Key': 'key-1',
    });
    expect(mockCallApi).toHaveBeenCalledWith('/v1/participants/item-1/verify', {
      method: 'POST',
      headers: { 'Idempotency-Key': 'key-1', 'If-Match': '"v1"' },
      body: { verify: ['name'], revoke: [] },
    });
  });

  it('drops an Idempotency-Key the API would refuse', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(200, { status: 'pending' }));
    await post(JSON.stringify({ review_version: 'v1' }), 'item-1', {
      'Idempotency-Key': 'k'.repeat(256),
    });
    expect(mockCallApi).toHaveBeenCalledWith('/v1/participants/item-1/verify', {
      method: 'POST',
      headers: { 'If-Match': '"v1"' },
      body: {},
    });
  });

  it('sends the review_version to the API as If-Match', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(200, { status: 'verified' }));
    const res = await post(JSON.stringify({ review_version: 'v1' }));
    expect(res.status).toBe(200);
    expect(mockCallApi).toHaveBeenCalledWith('/v1/participants/item-1/verify', {
      method: 'POST',
      headers: { 'If-Match': '"v1"' },
      body: {},
    });
  });

  it('forwards the body unchanged when it has no review_version', async () => {
    mockCallApi.mockResolvedValue(jsonResponse(428, { code: 'precondition_required' }));
    const res = await post(JSON.stringify({}));
    expect(res.status).toBe(428);
    expect(mockCallApi).toHaveBeenCalledWith('/v1/participants/item-1/verify', {
      method: 'POST',
      headers: {},
      body: {},
    });
  });

  it('passes a 409 DETAILS_CHANGED through', async () => {
    mockCallApi.mockResolvedValue(
      jsonResponse(409, {
        error: { code: 'DETAILS_CHANGED', fields: { changed_fields: ['phone'] } },
      }),
    );
    const res = await post(JSON.stringify({ review_version: 'v1' }));
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'DETAILS_CHANGED' } });
  });

  it('answers 400 for a malformed body without calling the API', async () => {
    const res = await post('not json');
    expect(res.status).toBe(400);
    expect(mockCallApi).not.toHaveBeenCalled();
  });

  it('answers 404 for an empty id', async () => {
    const res = await post(JSON.stringify({ review_version: 'v1' }), '');
    expect(res.status).toBe(404);
  });

  it('answers a proxy failure when the API call throws', async () => {
    mockCallApi.mockRejectedValue(new Error('boom'));
    const res = await post(JSON.stringify({ review_version: 'v1' }));
    expect(res.status).toBeGreaterThanOrEqual(500);
  });
});
