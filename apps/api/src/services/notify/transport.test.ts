/**
 * Unit tests for the API's email transports and the `EMAIL_TRANSPORT=ns` boot check (`@aggregator-dpg/api`).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import pino from 'pino';
import { FakeMailer } from '@aggregator-dpg/mailer';
import { NotifyTransportError } from '@aggregator-dpg/notification-client';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import {
  BatchEmailTransport,
  MailerEmailTransport,
  NotifyEmailTransport,
  assertEmailTransportConfig,
  emailTo,
  type EmailTransportConfig,
  type PortalEmail,
} from './transport.js';

const RECIPIENT = 'owner@enable.org';

/** A logger whose JSON lines are kept for inspection. */
function capturingLog() {
  const lines: string[] = [];
  const log = pino({ level: 'info' }, { write: (line: string) => lines.push(line) });
  return { log, entries: () => lines.map((l): unknown => JSON.parse(l)) };
}

const adminAction = (to = RECIPIENT): PortalEmail =>
  emailTo(
    to,
    { orgName: 'Alpha' },
    (v) => ({ subject: `About ${v.orgName}`, html: '<p>x</p>', text: 'x' }),
    (v) => ({ event_type: 'aggregator.org.admin_action', variables: { orgName: v.orgName } }),
  );

const transportDown = () => err(new NotifyTransportError('network down'));

describe('MailerEmailTransport', () => {
  it('sends the rendered message through the mailer', async () => {
    const mailer = new FakeMailer();
    const sent = await new MailerEmailTransport(() => mailer).send(adminAction());
    expect(sent.success).toBe(true);
    expect(mailer.outbox).toEqual([
      expect.objectContaining({ to: RECIPIENT, subject: 'About Alpha', text: 'x' }),
    ]);
  });

  it("reports the mailer's failure code, which is never a no-verdict failure", async () => {
    const mailer = new FakeMailer();
    mailer.failOnce({ code: 'TRANSPORT_FAILED', message: 'smtp down' });
    const sent = await new MailerEmailTransport(() => mailer).send(adminAction());
    expect(sent.success ? null : sent.error).toMatchObject({
      reason: 'TRANSPORT_FAILED',
      noVerdict: false,
      message: 'smtp down',
    });
  });
});

describe('NotifyEmailTransport', () => {
  let notify: NotificationClientFake;
  let captured: ReturnType<typeof capturingLog>;
  const send = (email: PortalEmail) =>
    new NotifyEmailTransport(notify, 15_000).send(email, {
      log: captured.log,
      requestId: 'req-1',
    });

  beforeEach(() => {
    notify = new NotificationClientFake();
    captured = capturingLog();
  });

  it('sends a normal-priority event with the request id and a fresh key per send', async () => {
    await send(adminAction());
    await send(adminAction());
    expect(notify.sent[0]).toEqual({
      event_type: 'aggregator.org.admin_action',
      to: { email: RECIPIENT },
      variables: { orgName: 'Alpha' },
      priority: 'normal',
      correlation_id: 'req-1',
      idempotency_key: expect.stringMatching(
        /^aggregator:aggregator\.org\.admin_action:[0-9a-f-]{36}$/,
      ),
    });
    expect(notify.sent[1]?.idempotency_key).not.toBe(notify.sent[0]?.idempotency_key);
  });

  it('keeps a key the email sets, for every retry', async () => {
    const email = adminAction();
    notify.enqueue(transportDown());
    await send({
      ...email,
      event: () => ({ ...email.event(), idempotency_key: 'aggregator:x:1' }),
    });
    expect(notify.sent.map((e) => e.idempotency_key)).toEqual(['aggregator:x:1', 'aggregator:x:1']);
  });

  it('logs an accepted send with the notify fields and no address or value', async () => {
    const sent = await send(adminAction());
    expect(sent.success).toBe(true);
    const [entry] = captured.entries();
    expect(entry).toMatchObject({
      sub_operation: 'notify.send',
      status: 'success',
      event_type: 'aggregator.org.admin_action',
      notify_result: 'accepted',
      notification_event_id: 'fake-event-1',
      http_status: 202,
    });
    expect(JSON.stringify(entry)).not.toContain(RECIPIENT);
    expect(JSON.stringify(entry)).not.toContain('Alpha');
  });

  it('reports a refusal as failed with a verdict', async () => {
    notify.enqueue(
      ok({ ok: false, status: 422, error: 'template_missing', kind: 'configuration' }),
    );
    const sent = await send(adminAction());
    expect(sent.success ? null : sent.error).toMatchObject({
      reason: 'template_missing',
      noVerdict: false,
    });
    expect(captured.entries()[0]).toMatchObject({
      status: 'failure',
      notify_result: 'refused',
      kind: 'configuration',
      http_status: 422,
    });
  });

  it('reports no answer after the retry as a no-verdict failure', async () => {
    notify.enqueue(transportDown(), transportDown());
    const sent = await send(adminAction());
    expect(sent.success ? null : sent.error).toMatchObject({
      reason: 'transport_error',
      noVerdict: true,
    });
  });

  it('refuses an address notification-service would reject without calling it', async () => {
    const sent = await send(adminAction(`a@${'x'.repeat(250)}.org`));
    expect(sent.success ? null : sent.error).toMatchObject({ reason: 'invalid_recipient' });
    expect(notify.sent).toHaveLength(0);
  });
});

describe('BatchEmailTransport', () => {
  const ctx = { log: pino({ level: 'silent' }), requestId: 'req-1' };

  it('fails the rest of the batch at once after a send with no verdict', async () => {
    const notify = new NotificationClientFake();
    notify.enqueue(transportDown(), transportDown());
    const batch = new BatchEmailTransport(new NotifyEmailTransport(notify, 15_000));
    await batch.send(adminAction(), ctx);
    const skipped = await batch.send(adminAction(), ctx);
    expect(skipped.success ? null : skipped.error).toMatchObject({
      reason: 'skipped_after_no_verdict',
      noVerdict: false,
    });
    expect(notify.sent).toHaveLength(2);
  });

  it('keeps sending after a refusal', async () => {
    const notify = new NotificationClientFake();
    notify.enqueue(ok({ ok: false, status: 400, error: 'invalid_request' }));
    const batch = new BatchEmailTransport(new NotifyEmailTransport(notify, 15_000));
    await batch.send(adminAction(), ctx);
    expect((await batch.send(adminAction(), ctx)).success).toBe(true);
  });
});

describe('assertEmailTransportConfig', () => {
  const nsConfig: EmailTransportConfig = {
    EMAIL_TRANSPORT: 'ns',
    NOTIFICATION_SERVICE_ENDPOINT: 'http://notification-service.local:3000',
    NOTIFY_CLIENT_ID: 'aggregator-notify',
    NOTIFY_CLIENT_SECRET: 'not-a-real-secret',
    NOTIFY_TIMEOUT_MS: 5_000,
    NOTIFY_SEND_BUDGET_MS: 15_000,
    NOTIFY_ATTACHMENT_MAX_FILES: 3,
    NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES: 5 * 1024 * 1024,
  };

  beforeEach(() => {
    vi.stubEnv('KEYCLOAK_URL', 'http://kc.local');
    vi.stubEnv('KEYCLOAK_REALM', 'bluedots');
    vi.stubEnv('SUPPORT_EMAIL', 'support@org.com, ops@org.com');
    vi.stubEnv('SUPPORT_CC_EMAIL', 'cc@org.com');
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_FILES', '3');
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES', String(5 * 1024 * 1024));
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('accepts a complete ns setup', () => {
    expect(() => assertEmailTransportConfig(nsConfig)).not.toThrow();
  });

  it('checks nothing with the mailer', () => {
    vi.stubEnv('KEYCLOAK_URL', undefined);
    expect(() =>
      assertEmailTransportConfig({
        ...nsConfig,
        EMAIL_TRANSPORT: 'mailer',
        NOTIFICATION_SERVICE_ENDPOINT: undefined,
        NOTIFY_CLIENT_SECRET: undefined,
      }),
    ).not.toThrow();
  });

  it('names every missing connection setting', () => {
    vi.stubEnv('KEYCLOAK_URL', undefined);
    vi.stubEnv('KEYCLOAK_REALM', undefined);
    expect(() =>
      assertEmailTransportConfig({
        ...nsConfig,
        NOTIFICATION_SERVICE_ENDPOINT: undefined,
        NOTIFY_CLIENT_SECRET: undefined,
      }),
    ).toThrow(
      'NOTIFICATION_SERVICE_ENDPOINT is not set; NOTIFY_CLIENT_SECRET is not set; KEYCLOAK_URL is not set; KEYCLOAK_REALM is not set',
    );
  });

  it('refuses an invalid support address without naming it', () => {
    vi.stubEnv('SUPPORT_CC_EMAIL', 'not-an-address');
    expect(() => assertEmailTransportConfig(nsConfig)).toThrow(
      /SUPPORT_EMAIL or SUPPORT_CC_EMAIL holds an invalid address/,
    );
    expect(() => assertEmailTransportConfig(nsConfig)).not.toThrow(/not-an-address/);
  });

  it('refuses more than 10 cc addresses after de-duplication', () => {
    const cc = Array.from({ length: 10 }, (_, i) => `cc${i}@org.com`);
    vi.stubEnv('SUPPORT_CC_EMAIL', [...cc, 'OPS@org.com'].join(','));
    expect(() => assertEmailTransportConfig(nsConfig)).toThrow(/more than 10 cc/);
    vi.stubEnv('SUPPORT_CC_EMAIL', cc.slice(1).join(','));
    expect(() => assertEmailTransportConfig(nsConfig)).not.toThrow();
  });

  it("refuses attachment limits above notification-service's", () => {
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_FILES', '4');
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES', String(5 * 1024 * 1024 + 1));
    expect(() => assertEmailTransportConfig(nsConfig)).toThrow(
      'SUPPORT_ATTACHMENT_MAX_FILES is above NOTIFY_ATTACHMENT_MAX_FILES (3); SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES is above NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES (5242880)',
    );
  });

  it("accepts larger support limits when notification-service's are raised", () => {
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_FILES', '5');
    vi.stubEnv('SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES', String(8 * 1024 * 1024));
    expect(() =>
      assertEmailTransportConfig({
        ...nsConfig,
        NOTIFY_ATTACHMENT_MAX_FILES: 5,
        NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES: 8 * 1024 * 1024,
      }),
    ).not.toThrow();
  });
});
