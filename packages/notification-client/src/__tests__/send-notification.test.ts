import { afterEach, describe, expect, it, vi } from 'vitest';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { NotificationClientBase, type NotifyResult, type NotifySendError } from '../interface.js';
import {
  notifyLogFields,
  sendNotification,
  type SendNotificationEvent,
} from '../send-notification.js';
import { DisabledNotificationClient } from '../disabled.js';
import { accepted, fakeServer, json, problem } from './fake-server.js';

const event: SendNotificationEvent = {
  event_type: 'aggregator.support.request',
  to: { email: 'support@example.org' },
  cc: ['ops@example.org'],
  reply_to: 'user@example.org',
  variables: { name: 'Asha' },
  idempotency_key: 'aggregator:support:SR-1',
};

function setup() {
  const server = fakeServer();
  const send = (e: SendNotificationEvent = event, budgetMs?: number) =>
    sendNotification(e, { client: server.client(), ...(budgetMs ? { budgetMs } : {}) });
  const keys = () => server.notifyRequests.map((r) => r.body['idempotency_key']);
  return { server, send, keys };
}

afterEach(() => {
  vi.useRealTimers();
});

describe('sendNotification', () => {
  it.each([202, 200])('reports a %i as accepted', async (status) => {
    const { server, send } = setup();
    server.notifyReplies.push(accepted(status, 'evt-9'));

    expect(await send()).toEqual({ result: 'accepted', status, notification_event_id: 'evt-9' });
  });

  it('reports a Keycloak 4xx as a configuration refusal without calling NS', async () => {
    const { server, send } = setup();
    server.tokenReplies.push(json(401, { error: 'invalid_client' }));

    expect(await send()).toEqual({
      result: 'refused',
      code: 'token_refused',
      kind: 'configuration',
    });
    expect(server.notifyRequests).toHaveLength(0);
  });

  it('reports a disabled client as a configuration refusal', async () => {
    expect(await sendNotification(event, { client: new DisabledNotificationClient() })).toEqual({
      result: 'refused',
      code: 'not_configured',
      kind: 'configuration',
    });
  });

  it.each([
    ['a network failure', new TypeError('fetch failed')],
    ['a 500', problem(500, 'Internal Server Error')],
    ['a 503', problem(503, 'idempotency_store_unavailable')],
  ])('retries once with the same key after %s', async (_, reply) => {
    const { server, send, keys } = setup();
    server.notifyReplies.push(reply, accepted(200));

    expect(await send()).toMatchObject({ result: 'accepted', status: 200 });
    expect(keys()).toEqual([event.idempotency_key, event.idempotency_key]);
  });

  it('waits before retrying a send that got no verdict', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { server, send } = setup();
    server.notifyReplies.push(new TypeError('fetch failed'), accepted(200));

    const outcome = send();
    await vi.advanceTimersByTimeAsync(249);
    expect(server.notifyRequests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await outcome).toMatchObject({ result: 'accepted', status: 200 });
  });

  it('waits and retries when the retry after a timeout finds the key in progress', async () => {
    const { server, keys } = setup();
    server.notifyReplies.push('hang', problem(409, 'idempotency_in_progress'), accepted(200));

    expect(await sendNotification(event, { client: server.client(20) })).toMatchObject({
      result: 'accepted',
      status: 200,
    });
    expect(keys()).toEqual([event.idempotency_key, event.idempotency_key, event.idempotency_key]);
  });

  it('retries a send with no verdict once, even after an in-progress wait', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { server, send } = setup();
    server.notifyReplies.push(
      new TypeError('fetch failed'),
      problem(409, 'idempotency_in_progress'),
      new TypeError('fetch failed'),
    );

    const outcome = send();
    await vi.advanceTimersByTimeAsync(1_250);

    expect(await outcome).toEqual({ result: 'unknown', code: 'transport_error' });
    expect(server.notifyRequests).toHaveLength(3);
  });

  it('retries once after a Keycloak 5xx', async () => {
    const { server, send } = setup();
    server.tokenReplies.push(json(503, {}));

    expect(await send()).toMatchObject({ result: 'accepted' });
    expect(server.tokenCalls()).toBe(2);
  });

  it('reports unknown when the retry also gets no verdict', async () => {
    const { server, send } = setup();
    server.notifyReplies.push(new TypeError('fetch failed'), new TypeError('fetch failed'));

    expect(await send()).toEqual({ result: 'unknown', code: 'transport_error' });
    expect(server.notifyRequests).toHaveLength(2);
  });

  it('reports unknown with the NS code when NS stays unavailable', async () => {
    const { server, send } = setup();
    server.notifyReplies.push(
      problem(503, 'network_not_configured'),
      problem(503, 'network_not_configured'),
    );

    expect(await send()).toEqual({
      result: 'unknown',
      code: 'network_not_configured',
      status: 503,
    });
  });

  it('applies the default rule to other 5xx answers', async () => {
    const { server, send } = setup();
    server.notifyReplies.push(
      new Response('bad gateway', { status: 502 }),
      new Response('', { status: 502 }),
    );

    expect(await send()).toEqual({ result: 'unknown', code: 'http_502', status: 502 });
    expect(server.notifyRequests).toHaveLength(2);
  });

  it('waits 1 s after idempotency_in_progress, then retries with the same key', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { server, send, keys } = setup();
    server.notifyReplies.push(problem(409, 'idempotency_in_progress'), accepted(200));

    const outcome = send();
    await vi.advanceTimersByTimeAsync(999);
    expect(server.notifyRequests).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);

    expect(await outcome).toMatchObject({ result: 'accepted', status: 200 });
    expect(keys()).toEqual([event.idempotency_key, event.idempotency_key]);
  });

  it('reports unknown when the key is still in progress after the retry', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { server, send } = setup();
    server.notifyReplies.push(
      problem(409, 'idempotency_in_progress'),
      problem(409, 'idempotency_in_progress'),
    );

    const outcome = send();
    await vi.advanceTimersByTimeAsync(1_000);

    expect(await outcome).toEqual({
      result: 'unknown',
      code: 'idempotency_in_progress',
      status: 409,
    });
  });

  it.each([
    [problem(400, 'VALIDATION_ERROR'), { code: 'VALIDATION_ERROR', kind: 'caller', status: 400 }],
    [new Response('', { status: 400 }), { code: 'http_400', kind: 'caller', status: 400 }],
    [problem(413, 'Payload Too Large'), { code: 'http_413', kind: 'caller', status: 413 }],
    [
      problem(422, 'template_missing', { kind: 'configuration' }),
      { code: 'template_missing', kind: 'configuration', status: 422 },
    ],
    [
      problem(422, 'variable_missing', { kind: 'caller' }),
      { code: 'variable_missing', kind: 'caller', status: 422 },
    ],
    [
      problem(409, 'idempotency_key_priority_mismatch'),
      { code: 'idempotency_key_priority_mismatch', kind: 'caller', status: 409 },
    ],
    [
      problem(409, 'duplicate-fallback'),
      { code: 'duplicate-fallback', kind: 'caller', status: 409 },
    ],
    [new Response('', { status: 404 }), { code: 'http_404', kind: 'configuration', status: 404 }],
    [problem(404, 'Not Found'), { code: 'http_404', kind: 'configuration', status: 404 }],
    [problem(405, 'Method Not Allowed'), { code: 'http_405', kind: 'configuration', status: 405 }],
    [
      json(415, { message: 'unsupported' }),
      { code: 'http_415', kind: 'configuration', status: 415 },
    ],
  ])('refuses without a retry: %#', async (reply, expected) => {
    const { server, send } = setup();
    server.notifyReplies.push(reply);

    expect(await send()).toEqual({ result: 'refused', ...expected });
    expect(server.notifyRequests).toHaveLength(1);
  });

  it('reports a 401 after the token refresh as a configuration refusal', async () => {
    const { server, send } = setup();
    server.notifyReplies.push(
      problem(401, 'Token expired'),
      problem(401, 'Token client not accepted'),
    );

    expect(await send()).toEqual({
      result: 'refused',
      code: 'http_401',
      kind: 'configuration',
      status: 401,
    });
  });

  it('reports a 403 as a configuration refusal', async () => {
    const { server, send } = setup();
    server.notifyReplies.push(problem(403, 'Insufficient scope', { required: 'notify:send' }));

    expect(await send()).toEqual({
      result: 'refused',
      code: 'http_403',
      kind: 'configuration',
      status: 403,
    });
  });

  it('stops a slow send when the budget runs out', async () => {
    const { server, send } = setup();
    server.notifyReplies.push('hang');
    const started = Date.now();

    expect(await send(event, 50)).toEqual({ result: 'unknown', code: 'budget_exhausted' });
    expect(Date.now() - started).toBeLessThan(500);
    expect(server.notifyRequests).toHaveLength(1);
  });

  it('stops during the in-progress wait when the budget runs out', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { server, send } = setup();
    server.notifyReplies.push(problem(409, 'idempotency_in_progress'));

    const outcome = send(event, 500);
    await vi.advanceTimersByTimeAsync(500);

    expect(await outcome).toEqual({ result: 'unknown', code: 'budget_exhausted' });
    expect(server.notifyRequests).toHaveLength(1);
  });

  it.each<[string, Partial<SendNotificationEvent>]>([
    ['an empty to', { to: { email: '' } }],
    ['a malformed to', { to: { email: 'not-an-email' } }],
    ['a to over 254 characters', { to: { email: `${'a'.repeat(64)}@${'b'.repeat(186)}.org` } }],
    ['a malformed cc', { cc: ['ops@example.org', 'nope'] }],
    ['a malformed reply_to', { reply_to: 'user@' }],
  ])('refuses %s locally', async (_, change) => {
    const { server, send } = setup();

    expect(await send({ ...event, ...change })).toEqual({
      result: 'refused',
      code: 'invalid_recipient',
      kind: 'caller',
    });
    expect(server.notifyRequests).toHaveLength(0);
    expect(server.tokenCalls()).toBe(0);
  });

  it('never throws, even when the client fails unexpectedly', async () => {
    class BrokenClient extends NotificationClientBase {
      override send(): Promise<Result<NotifyResult, NotifySendError>> {
        return Promise.reject(new Error('boom'));
      }
    }

    expect(await sendNotification(event, { client: new BrokenClient() })).toEqual({
      result: 'unknown',
      code: 'unexpected_error',
    });
  });
});

describe('notifyLogFields', () => {
  it('carries the event id for an accepted send', () => {
    expect(
      notifyLogFields('aggregator.invite.org', {
        result: 'accepted',
        status: 202,
        notification_event_id: 'evt-1',
      }),
    ).toEqual({
      event_type: 'aggregator.invite.org',
      notify_result: 'accepted',
      http_status: 202,
      notification_event_id: 'evt-1',
    });
  });

  it('carries the code as error, and the kind, for a refusal', () => {
    expect(
      notifyLogFields('aggregator.invite.org', {
        result: 'refused',
        code: 'template_missing',
        kind: 'configuration',
        status: 422,
      }),
    ).toEqual({
      event_type: 'aggregator.invite.org',
      notify_result: 'refused',
      http_status: 422,
      error: 'template_missing',
      kind: 'configuration',
    });
  });
});
