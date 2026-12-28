import { inspect } from 'node:util';
import { describe, expect, it } from 'vitest';
import { ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  NotifyTokenRefusedError,
  NotifyTransportError,
  type NotifyEvent,
  type NotifyResult,
  type NotifySendError,
} from '../interface.js';
import { CLIENT_SECRET, accepted, fakeServer, json, problem, type Reply } from './fake-server.js';

const event: NotifyEvent = {
  event_type: 'aggregator.invite.org',
  to: { email: 'owner@example.org' },
  variables: { orgName: 'Acme' },
  idempotency_key: 'aggregator:aggregator.invite.org:1',
  correlation_id: 'req-1',
};

function errorOf(result: Result<NotifyResult, NotifySendError>): NotifySendError | undefined {
  return result.success ? undefined : result.error;
}

describe('NotificationClient.send', () => {
  it('posts the event with a bearer token and returns the 202 verdict', async () => {
    const server = fakeServer();

    const result = await server.client().send(event);

    expect(result).toEqual(
      ok({
        ok: true,
        status: 202,
        body: { notification_event_id: 'evt-1', correlation_id: 'corr-1' },
      }),
    );
    const [request] = server.notifyRequests;
    expect(request?.headers.get('authorization')).toBe('Bearer token-1');
    expect(request?.headers.get('x-correlation-id')).toBe('req-1');
    expect(request?.body).toEqual({ ...event, priority: 'normal' });
  });

  it('returns a 200 replay as accepted', async () => {
    const server = fakeServer();
    server.notifyReplies.push(accepted(200, 'evt-first'));

    const result = await server.client().send(event);

    expect(result).toMatchObject({
      success: true,
      value: { ok: true, status: 200, body: { notification_event_id: 'evt-first' } },
    });
  });

  it('refreshes the token once after a 401 and retries', async () => {
    const server = fakeServer();
    server.notifyReplies.push(problem(401, 'Token expired'));

    const result = await server.client().send(event);

    expect(result).toMatchObject({ success: true, value: { ok: true, status: 202 } });
    expect(server.tokenCalls()).toBe(2);
    expect(server.notifyRequests.map((r) => r.headers.get('authorization'))).toEqual([
      'Bearer token-1',
      'Bearer token-2',
    ]);
  });

  it('returns a second 401 as a refusal', async () => {
    const server = fakeServer();
    server.notifyReplies.push(
      problem(401, 'Token expired'),
      problem(401, 'Token client not accepted'),
    );

    const result = await server.client().send(event);

    expect(result).toEqual(ok({ ok: false, status: 401, error: 'http_401' }));
    expect(server.notifyRequests).toHaveLength(2);
  });

  it('reads error and kind from a problem+json body', async () => {
    const server = fakeServer();
    server.notifyReplies.push(problem(422, 'template_missing', { kind: 'configuration' }));

    const result = await server.client().send(event);

    expect(result).toEqual(
      ok({
        ok: false,
        status: 422,
        error: 'template_missing',
        kind: 'configuration',
      }),
    );
  });

  it('uses http_<status> when the error body is not JSON', async () => {
    const server = fakeServer();
    server.notifyReplies.push(new Response('<html>Bad gateway</html>', { status: 502 }));

    const result = await server.client().send(event);

    expect(result).toEqual(ok({ ok: false, status: 502, error: 'http_502' }));
  });

  it.each([
    ['Payload Too Large', 413, 'http_413'],
    ['Not Found', 404, 'http_404'],
    ['Token expired', 401, 'http_401'],
    ['VALIDATION_ERROR', 400, 'VALIDATION_ERROR'],
    ['duplicate-fallback', 409, 'duplicate-fallback'],
    ['idempotency_in_progress', 409, 'idempotency_in_progress'],
  ])('reads the error %j as code %s', async (text, status, code) => {
    const server = fakeServer();
    server.notifyReplies.push(problem(status, text), problem(status, text));

    const result = await server.client().send(event);

    expect(result).toEqual(ok({ ok: false, status, error: code }));
  });

  it.each([
    ['http://ns.test', 'http://ns.test/v1/notify'],
    ['http://gw.test/ns', 'http://gw.test/ns/v1/notify'],
    ['http://gw.test/ns/', 'http://gw.test/ns/v1/notify'],
  ])('posts to %s as %s', async (baseUrl, url) => {
    const server = fakeServer();

    await server.client(1_000, baseUrl).send(event);

    expect(server.notifyRequests.map((r) => r.url)).toEqual([url]);
  });

  it.each([400, 401])(
    'returns NotifyTokenRefusedError when Keycloak answers %i',
    async (status) => {
      const server = fakeServer();
      server.tokenReplies.push(json(status, { error: 'invalid_client' }));

      const error = await server.client().send(event).then(errorOf);

      expect(error).toBeInstanceOf(NotifyTokenRefusedError);
      expect(error).toMatchObject({ status });
      expect(server.notifyRequests).toHaveLength(0);
    },
  );

  it.each<[string, Reply, string]>([
    ['a 503', json(503, { error: 'unavailable' }), 'token request failed with status 503'],
    ['a network failure', new TypeError('fetch failed'), 'token request failed'],
    ['a timeout', 'hang', 'token request timed out'],
  ])('returns NotifyTransportError when Keycloak gives %s', async (_, reply, message) => {
    const server = fakeServer();
    server.tokenReplies.push(reply);

    const error = await server.client(20).send(event).then(errorOf);

    expect(error).toBeInstanceOf(NotifyTransportError);
    expect(error).toMatchObject({ message });
  });

  it.each([400, 401, 503])(
    'keeps the secret and Keycloak body out of the error for a Keycloak %i',
    async (status) => {
      const server = fakeServer();
      const keycloakBody = `invalid_client: secret ${CLIENT_SECRET} rejected`;
      server.tokenReplies.push(new Response(keycloakBody, { status }));

      const error = await server.client().send(event).then(errorOf);

      const rendered = [inspect(error, { depth: 10 }), JSON.stringify(error)].join('\n');
      expect(rendered).not.toContain(CLIENT_SECRET);
      expect(rendered).not.toContain('invalid_client');
      expect(rendered).not.toContain('SIGNALSTACK');
    },
  );

  it('returns NotifyTransportError when NS cannot be reached', async () => {
    const server = fakeServer();
    server.notifyReplies.push(new TypeError('fetch failed'));

    expect(errorOf(await server.client().send(event))).toBeInstanceOf(NotifyTransportError);
  });

  it('returns NotifyTransportError when NS does not answer in time', async () => {
    const server = fakeServer();
    server.notifyReplies.push('hang');

    expect(errorOf(await server.client(20).send(event))).toMatchObject({
      message: 'notification service request failed (TimeoutError)',
    });
  });

  it('returns NotifyTransportError for a 2xx without a notification_event_id', async () => {
    const server = fakeServer();
    server.notifyReplies.push(json(202, { status: 'accepted' }));

    expect(errorOf(await server.client().send(event))).toBeInstanceOf(NotifyTransportError);
  });
});
