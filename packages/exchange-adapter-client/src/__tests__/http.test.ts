import { describe, expect, it, vi } from 'vitest';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { SignalStackTokenProviderFake } from '@aggregator-dpg/signalstack-writer/testing';
import { HttpExchangeAdapterClient } from '../http.js';
import { EXCHANGE_ADAPTER_ERROR_CODES as CODES, type ExchangeCallContext } from '../interface.js';
import {
  buildExchange,
  buildExchangePreview,
  buildHandshakeEvent,
  buildHandshakeRequest,
  buildMappingContent,
  buildSchemaView,
  buildSelfView,
} from '../testing.js';

const CTX: ExchangeCallContext = { actor: 'admin@example.org', requestId: 'req-abc' };
const BASE = 'http://adapter.internal:8081';

/** A token provider whose token changes when it is invalidated, as after a realm key rotation. */
class RotatingTokenProvider extends SignalStackTokenProviderFake {
  override invalidate(): void {
    super.invalidate();
    this.setToken('token-2');
  }
}

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function build(
  fetchImpl: typeof fetch,
  over: Partial<ConstructorParameters<typeof HttpExchangeAdapterClient>[0]> = {},
) {
  const tokens = new SignalStackTokenProviderFake('token-1');
  const client = new HttpExchangeAdapterClient({
    baseUrl: BASE,
    tokenProvider: tokens,
    timeoutMs: 1000,
    maxRetries: 0,
    retryBaseMs: 0,
    fetchImpl,
    ...over,
  });
  return { client, tokens };
}

/** Returns the init of the nth fetch call, with headers as a record. */
function initOf(
  fetchMock: ReturnType<typeof vi.fn>,
  n = 0,
): RequestInit & {
  headers: Record<string, string>;
} {
  return fetchMock.mock.calls[n]![1];
}

describe('HttpExchangeAdapterClient requests', () => {
  const peer = buildExchange();
  const req = buildHandshakeRequest();
  const mappings = [{ schemaPack: 'profile_1.0', mapTo: 'profile_2.0' }];

  const cases: {
    name: string;
    method: string;
    url: string;
    body?: unknown;
    reply: unknown;
    status?: number;
    run: (c: HttpExchangeAdapterClient) => Promise<{ success: boolean }>;
  }[] = [
    {
      name: 'listExchanges',
      method: 'GET',
      url: '/exchanges',
      reply: [peer],
      run: (c) => c.listExchanges(CTX),
    },
    {
      name: 'getExchange',
      method: 'GET',
      url: '/exchanges/exchange-b.example.org',
      reply: peer,
      run: (c) => c.getExchange(CTX, 'exchange-b.example.org'),
    },
    {
      name: 'previewExchange',
      method: 'POST',
      url: '/exchanges/preview',
      body: { domain: 'b.example.org' },
      reply: buildExchangePreview(),
      run: (c) => c.previewExchange(CTX, { domain: 'b.example.org' }),
    },
    {
      name: 'connectExchange',
      method: 'POST',
      url: '/exchanges',
      body: { domain: 'b.example.org', schemaPacks: ['profile_1.0'], mappings },
      reply: req,
      status: 201,
      run: (c) =>
        c.connectExchange(CTX, { domain: 'b.example.org', schemaPacks: ['profile_1.0'], mappings }),
    },
    {
      name: 'listRequests with filter',
      method: 'GET',
      url: '/requests?direction=incoming&state=pending',
      reply: [req],
      run: (c) => c.listRequests(CTX, { direction: 'incoming', state: 'pending' }),
    },
    {
      name: 'listRequests without filter',
      method: 'GET',
      url: '/requests',
      reply: [],
      run: (c) => c.listRequests(CTX, {}),
    },
    {
      name: 'approveRequest',
      method: 'POST',
      url: '/requests/req-1/approve',
      body: { schemaPacks: [] },
      reply: req,
      run: (c) => c.approveRequest(CTX, 'req-1', { schemaPacks: [] }),
    },
    {
      name: 'rejectRequest',
      method: 'POST',
      url: '/requests/req-1/reject',
      reply: req,
      run: (c) => c.rejectRequest(CTX, 'req-1'),
    },
    {
      name: 'resendRequest',
      method: 'POST',
      url: '/requests/req-1/resend',
      reply: req,
      run: (c) => c.resendRequest(CTX, 'req-1'),
    },
    {
      name: 'setRequestMappings',
      method: 'PUT',
      url: '/requests/req-1/mappings',
      body: { mappings },
      reply: req,
      run: (c) => c.setRequestMappings(CTX, 'req-1', { mappings }),
    },
    {
      name: 'withdrawRequest',
      method: 'POST',
      url: '/requests/req-1/withdraw',
      reply: { ...req, state: 'withdrawn' },
      run: (c) => c.withdrawRequest(CTX, 'req-1'),
    },
    {
      name: 'suspendExchange',
      method: 'POST',
      url: '/exchanges/x/suspend',
      reply: { status: 'suspended', deleted: 3 },
      run: (c) => c.suspendExchange(CTX, 'x'),
    },
    {
      name: 'syncExchange',
      method: 'POST',
      url: '/exchanges/x/sync',
      reply: { status: 'started' },
      run: (c) => c.syncExchange(CTX, 'x'),
    },
    {
      name: 'resumePack',
      method: 'POST',
      url: '/exchanges/x/packs/resume',
      body: { schemaPack: 'p1' },
      reply: peer,
      run: (c) => c.resumePack(CTX, 'x', 'p1'),
    },
    {
      name: 'resumeExchange',
      method: 'POST',
      url: '/exchanges/x/resume',
      reply: { status: 'active' },
      run: (c) => c.resumeExchange(CTX, 'x'),
    },
    {
      name: 'setMappings',
      method: 'PUT',
      url: '/exchanges/x/mappings',
      body: { mappings },
      reply: peer,
      run: (c) => c.setMappings(CTX, 'x', { mappings }),
    },
    {
      name: 'removeExchange',
      method: 'DELETE',
      url: '/exchanges/x',
      reply: { status: 'absent', deleted: 1 },
      run: (c) => c.removeExchange(CTX, 'x'),
    },
    {
      name: 'getSelf',
      method: 'GET',
      url: '/self',
      reply: buildSelfView({ registered: true, published: true, revision: 2, projectionTtl: 7200 }),
      run: (c) => c.getSelf(CTX),
    },
    {
      name: 'publishSelf',
      method: 'POST',
      url: '/self/publish',
      body: { projectionTtl: 3600 },
      reply: buildSelfView({ registered: true, published: true, revision: 3 }),
      run: (c) => c.publishSelf(CTX, { projectionTtl: 3600 }),
    },
    {
      name: 'setMappings with content',
      method: 'PUT',
      url: '/exchanges/x/mappings',
      body: { mappings: [{ ...mappings[0], content: '{"request":"$"}' }] },
      reply: peer,
      run: (c) =>
        c.setMappings(CTX, 'x', { mappings: [{ ...mappings[0]!, content: '{"request":"$"}' }] }),
    },
    {
      name: 'getMapping',
      method: 'GET',
      url: '/exchanges/x/mapping?schemaPack=https%3A%2F%2Fb.example.org%2Fp',
      reply: buildMappingContent(),
      run: (c) => c.getMapping(CTX, 'x', { schemaPack: 'https://b.example.org/p' }),
    },
    {
      name: 'getRequestMapping',
      method: 'GET',
      url: '/requests/r-1/mapping?schemaPack=https%3A%2F%2Fb.example.org%2Fp',
      reply: buildMappingContent(),
      run: (c) => c.getRequestMapping(CTX, 'r-1', { schemaPack: 'https://b.example.org/p' }),
    },
    {
      name: 'checkMapping',
      method: 'POST',
      url: '/mappings/check',
      body: { content: 'a: 1' },
      reply: { valid: false, format: 'yaml', errors: [{ message: 'bad', line: 3 }] },
      run: (c) => c.checkMapping(CTX, { content: 'a: 1' }),
    },
    {
      name: 'testMapping',
      method: 'POST',
      url: '/mappings/test',
      body: { exchangeId: 'x', schemaPack: 'p', mapTo: 'q', content: 'a: 1', sample: { id: 1 } },
      reply: {
        source: 'sample',
        input: { id: 1 },
        output: { id: '1' },
        errors: [{ message: 'm' }],
      },
      run: (c) =>
        c.testMapping(CTX, {
          exchangeId: 'x',
          schemaPack: 'p',
          mapTo: 'q',
          content: 'a: 1',
          sample: { id: 1 },
        }),
    },
    {
      name: 'getSchema',
      method: 'GET',
      url: '/schemas?pack=https%3A%2F%2Fa.example.org%2Fp',
      reply: buildSchemaView({
        sections: [{ title: 'Basics', fields: ['name'] }],
        fields: [{ name: 'name', required: true, private: false, enum: ['a', 1, true] }],
      }),
      run: (c) => c.getSchema(CTX, { pack: 'https://a.example.org/p' }),
    },
    {
      name: 'listEvents with exchange',
      method: 'GET',
      url: '/events?exchangeId=x',
      reply: [buildHandshakeEvent()],
      run: (c) => c.listEvents(CTX, { exchangeId: 'x' }),
    },
  ];

  it.each(cases)('$name sends the right request and parses the answer', async (c) => {
    const fetchMock = vi.fn(async () => json(c.status ?? 200, c.reply));
    const { client } = build(fetchMock as unknown as typeof fetch);

    const result = await c.run(client);

    expect(result.success).toBe(true);
    const [url] = fetchMock.mock.calls[0]! as unknown as [string];
    expect(url).toBe(`${BASE}/exchange/v1/operator${c.url}`);
    const init = initOf(fetchMock);
    expect(init.method).toBe(c.method);
    expect(init.headers).toMatchObject({
      authorization: 'Bearer token-1',
      'x-exchange-actor': 'admin@example.org',
      'x-request-id': 'req-abc',
    });
    if (c.body === undefined) {
      expect(init.body).toBeUndefined();
      expect(init.headers['content-type']).toBeUndefined();
    } else {
      expect(JSON.parse(String(init.body))).toEqual(c.body);
      expect(init.headers['content-type']).toBe('application/json');
    }
  });

  it('omits x-request-id when the context has none', async () => {
    const fetchMock = vi.fn(async () => json(200, []));
    const { client } = build(fetchMock as unknown as typeof fetch);
    await client.listExchanges({ actor: 'a@example.org' });
    expect(initOf(fetchMock).headers['x-request-id']).toBeUndefined();
  });

  it('encodes ids in the path', async () => {
    const fetchMock = vi.fn(async () => json(200, peer));
    const { client } = build(fetchMock as unknown as typeof fetch);
    await client.getExchange(CTX, 'a/b c');
    expect((fetchMock.mock.calls[0]! as unknown as [string])[0]).toBe(
      `${BASE}/exchange/v1/operator/exchanges/a%2Fb%20c`,
    );
  });

  it('strips trailing slashes from the base URL', async () => {
    const fetchMock = vi.fn(async () => json(200, []));
    const { client } = build(fetchMock as unknown as typeof fetch, { baseUrl: `${BASE}//` });
    await client.listExchanges(CTX);
    expect((fetchMock.mock.calls[0]! as unknown as [string])[0]).toBe(
      `${BASE}/exchange/v1/operator/exchanges`,
    );
  });

  it('keeps optional and nullable fields of the Adapter views', async () => {
    const fetchMock = vi.fn(async () =>
      json(200, { ...buildExchangePreview(), operatingProfile: null }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.previewExchange(CTX, { domain: 'b' });
    expect(r.success && r.value.operatingProfile).toBeNull();
  });
});

describe('HttpExchangeAdapterClient constructor', () => {
  it('requires a base URL and a positive timeout', () => {
    const tokenProvider = new SignalStackTokenProviderFake();
    const base = { tokenProvider, timeoutMs: 1, maxRetries: 0, retryBaseMs: 0 };
    expect(() => new HttpExchangeAdapterClient({ ...base, baseUrl: '' })).toThrow(/baseUrl/);
    expect(() => new HttpExchangeAdapterClient({ ...base, baseUrl: BASE, timeoutMs: 0 })).toThrow(
      /timeoutMs/,
    );
  });
});

describe('HttpExchangeAdapterClient timeout and retry', () => {
  it('times out an attempt that does not answer', async () => {
    const hang = vi.fn(
      (_url: string, init: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const { client } = build(hang as unknown as typeof fetch, { timeoutMs: 20 });

    const r = await client.listExchanges(CTX);

    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error).toBeInstanceOf(UpstreamError);
    expect(r.error.code).toBe(CODES.UNREACHABLE);
    expect(r.error.message).toMatch(/timed out after 20ms/);
    expect(r.error.details).toMatchObject({ timedOut: true });
  });

  it('retries a timeout, then succeeds', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const fetchMock = vi.fn().mockRejectedValueOnce(timeout).mockResolvedValueOnce(json(200, []));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 1 });
    expect((await client.listExchanges(CTX)).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([429, 500, 503, 504])('retries status %i', async (status) => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(status, { error: 'X', message: 'later' }))
      .mockResolvedValueOnce(json(200, []));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 1 });
    expect((await client.listExchanges(CTX)).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  // A change may already be applied when its answer is lost, so sending it
  // again would repeat it; only a 429 (not processed) is retried.
  it('does not resend a change after a timeout', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(timeout)
      .mockResolvedValueOnce(json(200, { status: 'absent', deleted: 0 }));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 2 });
    const r = await client.removeExchange(CTX, 'b.test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
  });

  it.each([500, 503])('does not resend a change after status %i', async (status) => {
    const fetchMock = vi.fn(async () => json(status, { error: 'DOWN', message: 'down' }));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 2 });
    await client.removeExchange(CTX, 'b.test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not resend a change after a transport error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 2 });
    await client.removeExchange(CTX, 'b.test');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('resends a change after a 429', async () => {
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: 'BUSY', message: 'later' }))
      .mockResolvedValueOnce(json(200, { status: 'absent', deleted: 0 }));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 1 });
    expect((await client.removeExchange(CTX, 'b.test')).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('does not resend a publish after a timeout or a 5xx, but does after a 429', async () => {
    const timeout = Object.assign(new Error('t'), { name: 'TimeoutError' });
    const lost = vi
      .fn()
      .mockRejectedValueOnce(timeout)
      .mockResolvedValue(json(200, buildSelfView()));
    await build(lost as unknown as typeof fetch, { maxRetries: 2 }).client.publishSelf(CTX, {});
    expect(lost).toHaveBeenCalledTimes(1);

    const down = vi.fn(async () => json(500, { error: 'INTERNAL', message: 'sign failed' }));
    await build(down as unknown as typeof fetch, { maxRetries: 2 }).client.publishSelf(CTX, {});
    expect(down).toHaveBeenCalledTimes(1);

    const busy = vi
      .fn()
      .mockResolvedValueOnce(json(429, { error: 'BUSY', message: 'later' }))
      .mockResolvedValueOnce(json(200, buildSelfView({ published: true })));
    const r = await build(busy as unknown as typeof fetch, { maxRetries: 1 }).client.publishSelf(
      CTX,
      {},
    );
    expect(r.success).toBe(true);
    expect(busy).toHaveBeenCalledTimes(2);
  });

  it('reports getSelf 404 (publishing not configured) as REJECTED with status 404', async () => {
    const fetchMock = vi.fn(async () =>
      json(404, { error: 'NOT_FOUND', message: 'not configured' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 2 });
    const r = await client.getSelf(CTX);
    expect(!r.success && r.error.code).toBe(CODES.REJECTED);
    expect(!r.success && r.error.details).toMatchObject({ status: 404 });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('does not retry a 4xx answer', async () => {
    const fetchMock = vi.fn(async () => json(404, { error: 'NOT_FOUND', message: 'no peer' }));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 3 });
    await client.getExchange(CTX, 'x');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('returns UNREACHABLE after the retries run out on a transport error', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError('fetch failed'));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 2 });

    const r = await client.listExchanges(CTX);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
    expect(!r.success && r.error.details).toMatchObject({ timedOut: false });
  });

  it('returns UNREACHABLE after the retries run out on a 5xx answer', async () => {
    const fetchMock = vi.fn(async () => json(503, { error: 'DOWN', message: 'down' }));
    const { client } = build(fetchMock as unknown as typeof fetch, { maxRetries: 1 });

    const r = await client.listExchanges(CTX);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
    expect(!r.success && r.error.details).toMatchObject({ status: 503, adapterCode: 'DOWN' });
  });

  it('waits retryBaseMs * 2^attempt between retries', async () => {
    vi.useFakeTimers();
    try {
      const fetchMock = vi.fn().mockRejectedValue(new TypeError('down'));
      const { client } = build(fetchMock as unknown as typeof fetch, {
        maxRetries: 2,
        retryBaseMs: 100,
      });
      const pending = client.listExchanges(CTX);
      await vi.advanceTimersByTimeAsync(0);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(100);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(199);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      await vi.advanceTimersByTimeAsync(1);
      expect(fetchMock).toHaveBeenCalledTimes(3);
      expect((await pending).success).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('HttpExchangeAdapterClient token handling', () => {
  it('refreshes the token once on a 401 and retries with the new token', async () => {
    const tokens = new RotatingTokenProvider('token-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED', message: 'not valid' }))
      .mockResolvedValueOnce(json(200, []));
    const client = new HttpExchangeAdapterClient({
      baseUrl: BASE,
      tokenProvider: tokens,
      timeoutMs: 1000,
      maxRetries: 0,
      retryBaseMs: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const r = await client.listExchanges(CTX);

    expect(r.success).toBe(true);
    expect(tokens.invalidateCount).toBe(1);
    expect(initOf(fetchMock, 0).headers.authorization).toBe('Bearer token-1');
    expect(initOf(fetchMock, 1).headers.authorization).toBe('Bearer token-2');
    expect(initOf(fetchMock, 1).headers['x-exchange-actor']).toBe('admin@example.org');
  });

  it('does not use the retry budget for the token refresh', async () => {
    const tokens = new RotatingTokenProvider('token-1');
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(json(401, { error: 'UNAUTHENTICATED', message: 'x' }))
      .mockResolvedValueOnce(json(503, { error: 'DOWN', message: 'x' }))
      .mockResolvedValueOnce(json(200, []));
    const client = new HttpExchangeAdapterClient({
      baseUrl: BASE,
      tokenProvider: tokens,
      timeoutMs: 1000,
      maxRetries: 1,
      retryBaseMs: 0,
      fetchImpl: fetchMock as unknown as typeof fetch,
    });
    expect((await client.listExchanges(CTX)).success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('gives up after a second 401 and reports AUTH_FAILED', async () => {
    const fetchMock = vi.fn(async () => json(401, { error: 'UNAUTHENTICATED', message: 'bad' }));
    const { client, tokens } = build(fetchMock as unknown as typeof fetch);

    const r = await client.listExchanges(CTX);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(tokens.invalidateCount).toBe(1);
    expect(!r.success && r.error.code).toBe(CODES.AUTH_FAILED);
    expect(!r.success && r.error.details).toMatchObject({ status: 401 });
  });

  it('returns the 401 as AUTH_FAILED when the refresh itself fails', async () => {
    const fetchMock = vi.fn(async () => json(401, { error: 'UNAUTHENTICATED', message: 'bad' }));
    const { client, tokens } = build(fetchMock as unknown as typeof fetch);
    const original = tokens.getToken.bind(tokens);
    let calls = 0;
    tokens.getToken = async () => {
      calls += 1;
      if (calls === 2) tokens.failNext();
      return original();
    };

    const r = await client.listExchanges(CTX);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(!r.success && r.error.code).toBe(CODES.AUTH_FAILED);
  });

  it('reports a 403 as AUTH_FAILED without refreshing', async () => {
    const fetchMock = vi.fn(async () => json(403, { error: 'FORBIDDEN', message: 'no client' }));
    const { client, tokens } = build(fetchMock as unknown as typeof fetch);

    const r = await client.listExchanges(CTX);

    expect(tokens.invalidateCount).toBe(0);
    expect(!r.success && r.error.code).toBe(CODES.AUTH_FAILED);
  });

  it('returns UNREACHABLE without calling the Adapter when the token grant fails', async () => {
    const fetchMock = vi.fn();
    const { client, tokens } = build(fetchMock as unknown as typeof fetch);
    tokens.failNext();

    const r = await client.listExchanges(CTX);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
    expect(!r.success && r.error.message).toMatch(/token grant failed/);
  });
});

describe('HttpExchangeAdapterClient error mapping', () => {
  it.each([
    [400, 'INVALID_REQUEST'],
    [404, 'NOT_FOUND'],
    [409, 'CONFLICT'],
    [410, 'EXPIRED'],
  ])('maps %i to REJECTED with the Adapter message', async (status, adapterCode) => {
    const fetchMock = vi.fn(async () =>
      json(status, { error: adapterCode, message: 'the reason' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);

    const r = await client.approveRequest(CTX, 'r', { schemaPacks: [] });

    expect(r.success).toBe(false);
    if (r.success) return;
    expect(r.error.code).toBe(CODES.REJECTED);
    expect(r.error.message).toBe('the reason');
    expect(r.error.details).toMatchObject({ status, adapterCode });
  });

  it('keeps the errors of a refused mapping in the details', async () => {
    const errors = [{ message: 'bad expression', line: 4 }, { message: 'no required' }];
    const fetchMock = vi.fn(async () =>
      json(400, { error: 'MAPPING_INVALID', message: 'the mapping does not check', errors }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.setMappings(CTX, 'x', { mappings: [] });
    expect(!r.success && r.error.code).toBe(CODES.REJECTED);
    expect(!r.success && r.error.details).toMatchObject({
      status: 400,
      adapterCode: 'MAPPING_INVALID',
      errors,
    });
  });

  it('drops a malformed errors list but keeps the refusal', async () => {
    const fetchMock = vi.fn(async () =>
      json(400, { error: 'MAPPING_INVALID', message: 'no', errors: 'x' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.setMappings(CTX, 'x', { mappings: [] });
    expect(!r.success && r.error.details).toMatchObject({ adapterCode: 'MAPPING_INVALID' });
    expect(!r.success && r.error.details).not.toHaveProperty('errors');
  });

  it('keeps the packs of a refused connect in the details', async () => {
    const fetchMock = vi.fn(async () =>
      json(409, {
        error: 'PACKS_ALREADY_GRANTED',
        message: 'already granted',
        packs: ['p1', 'p2'],
      }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.connectExchange(CTX, { domain: 'b', schemaPacks: ['p1'], mappings: [] });
    expect(!r.success && r.error.code).toBe(CODES.REJECTED);
    expect(!r.success && r.error.details).toMatchObject({
      status: 409,
      adapterCode: 'PACKS_ALREADY_GRANTED',
      packs: ['p1', 'p2'],
    });
  });

  it('drops a malformed packs list but keeps the refusal', async () => {
    const fetchMock = vi.fn(async () =>
      json(409, { error: 'REQUEST_PENDING', message: 'pending', packs: 'x' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.connectExchange(CTX, { domain: 'b', schemaPacks: ['p1'], mappings: [] });
    expect(!r.success && r.error.details).toMatchObject({ adapterCode: 'REQUEST_PENDING' });
    expect(!r.success && r.error.details).not.toHaveProperty('packs');
  });

  it('reports a 409 NOT_PENDING on withdraw with its adapter code', async () => {
    const fetchMock = vi.fn(async () =>
      json(409, { error: 'NOT_PENDING', message: 'not pending' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.withdrawRequest(CTX, 'req-1');
    expect(!r.success && r.error.details).toMatchObject({
      status: 409,
      adapterCode: 'NOT_PENDING',
    });
  });

  it('reports a 409 NO_SAMPLE as REJECTED with its adapter code', async () => {
    const fetchMock = vi.fn(async () => json(409, { error: 'NO_SAMPLE', message: 'paste one' }));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.testMapping(CTX, {
      exchangeId: 'x',
      schemaPack: 'p',
      mapTo: 'q',
      content: 'a',
    });
    expect(!r.success && r.error.details).toMatchObject({ status: 409, adapterCode: 'NO_SAMPLE' });
  });

  it('reports a 502 for an unfetchable mapping URL as PEER_FAILED', async () => {
    const fetchMock = vi.fn(async () =>
      json(502, { error: 'FETCH_FAILED', message: 'cannot fetch' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.getMapping(CTX, 'x', { schemaPack: 'p' });
    expect(!r.success && r.error.code).toBe(CODES.PEER_FAILED);
  });

  it('keeps a 4xx without a JSON body, with the status as the message', async () => {
    const fetchMock = vi.fn(async () => new Response('plain', { status: 400 }));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.listExchanges(CTX);
    expect(!r.success && r.error.code).toBe(CODES.REJECTED);
    expect(!r.success && r.error.message).toBe('HTTP 400');
  });

  it('maps a 502 with an Adapter error body to PEER_FAILED', async () => {
    const fetchMock = vi.fn(async () =>
      json(502, { error: 'PEER_UNVERIFIED', message: 'descriptor signature invalid' }),
    );
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.previewExchange(CTX, { domain: 'b' });
    expect(!r.success && r.error.code).toBe(CODES.PEER_FAILED);
    expect(!r.success && r.error.message).toBe('descriptor signature invalid');
  });

  it('maps a 502 without an Adapter error body (a gateway) to UNREACHABLE', async () => {
    const fetchMock = vi.fn(async () => new Response('Bad Gateway', { status: 502 }));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.listExchanges(CTX);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
  });

  it('truncates a long Adapter message', async () => {
    const fetchMock = vi.fn(async () => json(400, { error: 'X', message: 'm'.repeat(2000) }));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.listExchanges(CTX);
    expect(!r.success && r.error.message.length).toBe(500);
  });

  it('returns UNREACHABLE for a 2xx body that is not JSON', async () => {
    const fetchMock = vi.fn(async () => new Response('<html>', { status: 200 }));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.listExchanges(CTX);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
    expect(!r.success && r.error.message).toMatch(/not JSON/);
  });

  it('returns UNREACHABLE for a 2xx body of the wrong shape, listing the paths only', async () => {
    const fetchMock = vi.fn(async () => json(200, [{ id: 1 }]));
    const { client } = build(fetchMock as unknown as typeof fetch);
    const r = await client.listExchanges(CTX);
    expect(!r.success && r.error.code).toBe(CODES.UNREACHABLE);
    expect(!r.success && JSON.stringify(r.error.details)).toContain('0.id');
  });
});
