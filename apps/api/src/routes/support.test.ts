// Flag-gated by SUPPORT_EMAIL; set it before any import that pulls in
// `config` (config.ts parses env once, at first import). The unset-flag
// scenarios live in the sibling `support.disabled.test.ts` file instead of
// toggling this env var mid-file, since the parsed `config` singleton can't
// be swapped once app.js has been imported.
//
// Multiple TO addresses + a CC address exercise the comma-separated
// normalisation in `supportEmail()` / `supportCc()` (both read live env).
process.env.SUPPORT_EMAIL = 'support@org.com, ops@org.com';
process.env.SUPPORT_CC_EMAIL = 'cc@org.com';

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import { _setSupportRateChecker } from '../services/support-rate.js';
import {
  ActorResolverFake,
  buildAdminActor,
  buildCoordinatorActor,
  _setActorResolver,
} from '../services/auth/actor/index.js';
import {
  DisabledNotificationClient,
  NotifyTransportError,
} from '@aggregator-dpg/notification-client';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import { NotifyEmailTransport, _setEmailTransport } from '../services/notify/transport.js';

/** A complete, valid submission body; override per-test. */
function validBody(overrides: Record<string, unknown> = {}) {
  return {
    name: 'Asha K',
    email: 'asha@example.com',
    phone: '+919000000000',
    type: 'complaint',
    details: 'It broke',
    consent: true,
    ...overrides,
  };
}

describe('support routes (SUPPORT_EMAIL configured)', () => {
  let app: FastifyInstance;
  let notify: NotificationClientFake;

  beforeEach(async () => {
    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'bluedots';
    _setAccessTokenVerifier(async (token) => {
      if (token === 'good-token') {
        return {
          sub: 'u1',
          user_id: 'agg-9',
          email: 'asha@example.com',
          preferred_username: 'Asha K',
          phone_number: '+919000000000',
        };
      }
      // An organisation owner signed in to the console: no `user_id`.
      if (token === 'owner-token') {
        return { sub: 'owner-sub', email: 'owner@org.com', preferred_username: 'owner@org.com' };
      }
      if (token === 'pending-token') {
        return { sub: 'p1', user_id: 'agg-pending', email: 'p@org.com' };
      }
      if (token === 'stranger-token') {
        return { sub: 'stranger-sub', email: 'x@org.com', preferred_username: 'x@org.com' };
      }
      throw new Error('invalid token');
    });

    notify = new NotificationClientFake();
    _setEmailTransport(new NotifyEmailTransport(notify, 15_000));

    // Every case here submits as the same user, and the per-user rate limit
    // (#551) is real when Redis is reachable — without this override the later
    // cases in this file would 429 instead of exercising what they assert. The
    // limit itself is covered in `support.attachments.test.ts`.
    _setSupportRateChecker(async () => ({ allowed: true, retryAfterSeconds: 0 }));

    const resolver = new ActorResolverFake();
    resolver.seed('owner-sub', buildAdminActor());
    resolver.seed('agg-9', buildCoordinatorActor());
    resolver.seed('agg-pending', buildCoordinatorActor({ active: false }));
    _setActorResolver(resolver);

    app = await buildApp();
  });

  afterEach(async () => {
    await app?.close();
    _setEmailTransport(null);
    _setAccessTokenVerifier(null);
    _setSupportRateChecker(null);
    _setActorResolver(null);
  });

  it('lets an organisation owner read the config and send a message', async () => {
    const config = await app.inject({
      method: 'GET',
      url: '/v1/support/config',
      headers: { authorization: 'Bearer owner-token' },
    });
    expect(config.statusCode).toBe(200);
    expect(config.json()).toMatchObject({ enabled: true });

    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer owner-token' },
      payload: validBody({ name: 'Org Owner', email: 'owner@org.com' }),
    });
    expect(res.statusCode).toBe(201);
    expect(notify.sent).toHaveLength(1);
    expect(notify.sent[0]!.reply_to).toBe('owner@org.com');
  });

  it('refuses a coordinator who has not activated yet', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer pending-token' },
      payload: validBody(),
    });
    expect(res.statusCode).toBe(403);
    expect(res.json()).toMatchObject({ error: { code: 'NOT_APPROVED' } });
    expect(notify.sent).toHaveLength(0);
  });

  it('refuses a token with no user_id that belongs to no account', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer stranger-token' },
      payload: validBody(),
    });
    expect(res.statusCode).toBe(403);
    expect(notify.sent).toHaveLength(0);
  });

  it('sends the support email to all TO + CC recipients and returns 201, with Reply-To + reference', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ details: 'It broke' }),
    });
    expect(res.statusCode).toBe(201);
    expect(res.json()).toMatchObject({ ok: true });
    // L1: the generated reference is returned to the caller (parity with signals-dpg).
    expect((res.json() as { reference: string }).reference).toMatch(/^SUP-\d{8}-[A-Z0-9]{6}$/);

    expect(notify.sent).toHaveLength(1);
    const sent = notify.sent[0]!;
    expect(sent.to).toEqual({ email: 'support@org.com' });
    expect(sent.cc).toEqual(['ops@org.com', 'cc@org.com']);
    expect(sent.reply_to).toBe('asha@example.com');
    expect(sent.variables).toMatchObject({
      type: 'Complaint',
      name: 'Asha K',
      details: 'It broke',
    });
  });

  it('uses the SUBMITTED (editable) name/email/phone, not the token claims', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({
        name: 'Different Name',
        email: 'typed@example.com',
        phone: '+918012345678',
        type: 'support_request',
      }),
    });
    expect(res.statusCode).toBe(201);
    const sent = notify.sent[0]!;
    expect(sent.reply_to).toBe('typed@example.com');
    expect(sent.variables).toMatchObject({
      type: 'Support Request',
      name: 'Different Name',
      email: 'typed@example.com',
      phone: '+918012345678',
    });
  });

  it('returns 400 when consent is not true and does not send anything', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ consent: false }),
    });
    expect(res.statusCode).toBe(400);
    expect(notify.sent).toHaveLength(0);
  });

  it('returns 400 when neither email nor phone is provided', async () => {
    const body = validBody();
    delete (body as Record<string, unknown>).email;
    delete (body as Record<string, unknown>).phone;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: body,
    });
    expect(res.statusCode).toBe(400);
    expect(notify.sent).toHaveLength(0);
  });

  it('accepts a landline but refuses a +91 number without 10 digits', async () => {
    const send = (phone: string) =>
      app.inject({
        method: 'POST',
        url: '/v1/support',
        headers: { authorization: 'Bearer good-token' },
        payload: validBody({ phone }),
      });
    expect((await send('+911123456789')).statusCode).toBe(201);
    expect((await send('+91935350600')).statusCode).toBe(400);
  });

  it('emails the phone in E.164 form, however it was typed', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ phone: '098765 43210' }),
    });
    expect(res.statusCode).toBe(201);
    expect(notify.sent[0]!.variables.phone).toBe('+919876543210');
  });

  it('refuses a phone with letters in it', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ phone: '9876543210abc' }),
    });
    expect(res.statusCode).toBe(400);
    expect(notify.sent).toHaveLength(0);
  });

  it('accepts a submission with only a phone (no email) and adds no Reply-To', async () => {
    const body = validBody();
    delete (body as Record<string, unknown>).email;
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: body,
    });
    expect(res.statusCode).toBe(201);
    expect(notify.sent[0]!).not.toHaveProperty('reply_to');
  });

  it('returns 400 for empty details and does not send anything', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ details: '' }),
    });
    expect(res.statusCode).toBe(400);
    expect(notify.sent).toHaveLength(0);
  });

  it('returns 400 for whitespace-only details and does not send anything (M1)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody({ details: '   ' }),
    });
    expect(res.statusCode).toBe(400);
    expect(notify.sent).toHaveLength(0);
  });

  it('returns 401 without a Bearer token', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      payload: validBody(),
    });
    expect(res.statusCode).toBe(401);
    expect(notify.sent).toHaveLength(0);
  });

  it('returns 502 SUPPORT_SEND_FAILED when notification-service refuses the email', async () => {
    notify.enqueue(ok({ ok: false, status: 400, error: 'invalid_request' }));
    const res = await app.inject({
      method: 'POST',
      url: '/v1/support',
      headers: { authorization: 'Bearer good-token' },
      payload: validBody(),
    });
    expect(res.statusCode).toBe(502);
    const body = res.json() as { error: { code: string } };
    expect(body.error.code).toBe('SUPPORT_SEND_FAILED');
  });

  it('GET /v1/support/config reports enabled=true', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/v1/support/config',
      headers: { authorization: 'Bearer good-token' },
    });
    expect(res.statusCode).toBe(200);
    // The response also carries the attachment limits + allowlist (#551).
    expect(res.json()).toMatchObject({
      enabled: true,
      maxTotalBytes: 5 * 1024 * 1024,
      maxFiles: 3,
    });
    expect((res.json() as { allowedTypes: string[] }).allowedTypes).toContain('image/png');
  });

  it('GET /v1/support/config requires auth', async () => {
    const res = await app.inject({ method: 'GET', url: '/v1/support/config' });
    expect(res.statusCode).toBe(401);
  });
  describe('through notification-service', () => {
    const savedCc = process.env.SUPPORT_CC_EMAIL;

    const submit = (overrides: Record<string, unknown> = {}) =>
      app.inject({
        method: 'POST',
        url: '/v1/support',
        headers: { authorization: 'Bearer good-token', 'x-request-id': 'req-support' },
        payload: validBody(overrides),
      });

    beforeEach(() => {
      // Only Date is faked, so the send's own timers still run.
      vi.useFakeTimers({ now: new Date('2026-12-16T12:54:00Z'), toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
      process.env.SUPPORT_CC_EMAIL = savedCc;
    });

    it('sends the first SUPPORT_EMAIL as to, the rest as cc, with reply_to and a key per reference', async () => {
      const res = await submit();
      expect(res.statusCode).toBe(201);
      const { reference } = res.json() as { reference: string };
      expect(notify.sent).toHaveLength(1);
      const event = notify.sent[0]!;
      expect(event).toMatchObject({
        event_type: 'aggregator.support.request',
        to: { email: 'support@org.com' },
        cc: ['ops@org.com', 'cc@org.com'],
        reply_to: 'asha@example.com',
        priority: 'normal',
        idempotency_key: `aggregator:support:${reference}`,
        correlation_id: 'req-support',
      });
      expect(event.variables).toEqual({
        type: 'Complaint',
        name: 'Asha K',
        email: 'asha@example.com',
        phone: '+919000000000',
        details: 'It broke',
        reference,
        link: 'http://localhost:3000',
        submittedAt: '16 Dec 2026, 06:24 pm IST',
      });
      expect(event).not.toHaveProperty('attachments');
    });

    it('de-duplicates cc, and sends a missing email as a dash without reply_to', async () => {
      process.env.SUPPORT_CC_EMAIL = 'cc@org.com, OPS@org.com, support@org.com';
      const res = await submit({ email: undefined, type: 'support_request' });
      expect(res.statusCode).toBe(201);
      const event = notify.sent[0]!;
      expect(event.cc).toEqual(['ops@org.com', 'cc@org.com']);
      expect(event).not.toHaveProperty('reply_to');
      expect(event.variables).toMatchObject({ type: 'Support Request', email: '—' });
    });

    it('sends attachments as base64 with the with_attachments event', async () => {
      const content = Buffer.alloc(16, 7);
      const res = await submit({
        attachments: [
          { filename: 'evidence.png', contentType: 'image/png', data: content.toString('base64') },
        ],
      });
      expect(res.statusCode).toBe(201);
      const event = notify.sent[0]!;
      expect(event.event_type).toBe('aggregator.support.request.with_attachments');
      expect(event.variables).toMatchObject({
        attachmentCount: '1',
        attachmentList: 'evidence.png (16 B)',
      });
      expect(event.attachments).toEqual([
        { filename: 'evidence.png', contentType: 'image/png', data: content.toString('base64') },
      ]);
    });

    it('answers 502 SUPPORT_SEND_FAILED for a reply address notification-service would refuse', async () => {
      // Valid for the form (at most 320 characters) but over notification-service's 254.
      const longEmail = `asha@${Array.from({ length: 5 }, () => 'x'.repeat(60)).join('.')}.org`;
      const res = await submit({ email: longEmail });
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: { code: string } }).error.code).toBe('SUPPORT_SEND_FAILED');
      expect(notify.sent).toHaveLength(0);
    });

    it('answers 502 SUPPORT_SEND_FAILED when notification-service gives no answer', async () => {
      notify.enqueue(
        err(new NotifyTransportError('network down')),
        err(new NotifyTransportError('network down')),
      );
      const res = await submit();
      expect(res.statusCode).toBe(502);
      expect((res.json() as { error: { code: string } }).error.code).toBe('SUPPORT_SEND_FAILED');
    });

    it('answers 503 SUPPORT_NOT_CONFIGURED without the notification-service settings, using no rate slot', async () => {
      _setEmailTransport(new NotifyEmailTransport(new DisabledNotificationClient(), 15_000));
      let rateChecks = 0;
      _setSupportRateChecker(async () => {
        rateChecks += 1;
        return { allowed: true, retryAfterSeconds: 0 };
      });
      const res = await submit();
      expect(res.statusCode).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('SUPPORT_NOT_CONFIGURED');
      expect(rateChecks).toBe(0);
    });

    it('GET /v1/support/config reports enabled=false without the notification-service settings', async () => {
      _setEmailTransport(new NotifyEmailTransport(new DisabledNotificationClient(), 15_000));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/support/config',
        headers: { authorization: 'Bearer good-token' },
      });
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ enabled: false, maxFiles: 3 });
    });
  });
});
