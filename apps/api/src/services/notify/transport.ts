/**
 * How the API sends its emails (`@aggregator-dpg/api`): the one place that picks
 * the aggregator mailer or notification-service, from `EMAIL_TRANSPORT`.
 *
 * A call site describes each email twice, as today's rendered message and as a
 * notification-service event, and the chosen transport builds and sends only
 * its own form. {@link assertEmailTransportConfig} checks the `ns` settings at boot.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import { getMailer, type MailerAdapter, type SendInput } from '@aggregator-dpg/mailer';
import {
  NotificationClient,
  NotifyAddressSchema,
  notifyLogFields,
  sendNotification,
  type NotificationClientBase,
  type SendNotificationEvent,
} from '@aggregator-dpg/notification-client';
import { KeycloakClientCredentialsTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  config,
  supportAttachmentLimits,
  supportCc,
  supportEmail,
  type Config,
} from '../../config.js';
import type { RenderedEmail } from '../email-templates/render-case.js';
import { splitSupportRecipients, type NotifyContent } from './values.js';

/** A notification-service event before the transport adds the priority, correlation id and default key. */
export type PortalEvent = Omit<
  SendNotificationEvent,
  'idempotency_key' | 'priority' | 'correlation_id'
> & {
  /** Set when retries of the same request must reuse one key; otherwise one is generated. */
  idempotency_key?: string;
};

/** One email in both forms. Each form is built only when its transport is in use. */
export interface PortalEmail {
  /** Today's rendered message, for the mailer. */
  mail: () => SendInput;
  /** The event, for notification-service. */
  event: () => PortalEvent;
}

/** The request a send belongs to. */
export interface SendContext {
  log: FastifyBaseLogger;
  /** Sent to notification-service as `correlation_id`. */
  requestId: string;
}

/** An email that was not sent, or whose fate is not known. */
export class EmailSendError extends UpstreamError {
  /** The mailer's or notification-service's code. Safe to log. */
  readonly reason: string;
  /** No verdict was reached, so notification-service may still have accepted the email. */
  readonly noVerdict: boolean;

  constructor(message: string, reason: string, noVerdict: boolean) {
    super(message, { code: 'EMAIL_SEND_FAILED', details: { reason, noVerdict } });
    this.reason = reason;
    this.noVerdict = noVerdict;
  }
}

/** Sends the API's emails. */
export abstract class EmailTransportBase {
  /**
   * Sends one email.
   *
   * @returns Nothing on success, or why the email was not sent.
   */
  abstract send(email: PortalEmail, ctx: SendContext): Promise<Result<void, EmailSendError>>;
}

/** Renders the email and sends it through the aggregator mailer. */
export class MailerEmailTransport extends EmailTransportBase {
  private readonly mailer: () => MailerAdapter;

  /** @param mailer - Resolved on each send, so `_setMailer` in tests applies. */
  constructor(mailer: () => MailerAdapter = getMailer) {
    super();
    this.mailer = mailer;
  }

  override async send(email: PortalEmail): Promise<Result<void, EmailSendError>> {
    const sent = await this.mailer().send(email.mail());
    return sent.ok
      ? ok(undefined)
      : err(new EmailSendError(sent.error.message, sent.error.code, false));
  }
}

/** Sends the email as an event to notification-service and logs its answer. */
export class NotifyEmailTransport extends EmailTransportBase {
  private readonly client: NotificationClientBase;
  private readonly budgetMs: number;

  /** @param budgetMs - Overall time limit of one send, retries included. */
  constructor(client: NotificationClientBase, budgetMs: number) {
    super();
    this.client = client;
    this.budgetMs = budgetMs;
  }

  override async send(email: PortalEmail, ctx: SendContext): Promise<Result<void, EmailSendError>> {
    const start = Date.now();
    const { idempotency_key: key, ...event } = email.event();
    const outcome = await sendNotification(
      {
        ...event,
        priority: 'normal',
        idempotency_key: key ?? `aggregator:${event.event_type}:${randomUUID()}`,
        correlation_id: ctx.requestId,
      },
      { client: this.client, budgetMs: this.budgetMs },
    );
    const logged = {
      sub_operation: 'notify.send',
      latency_ms: Date.now() - start,
      ...notifyLogFields(event.event_type, outcome),
    };
    if (outcome.result === 'accepted') {
      ctx.log.info({ ...logged, status: 'success' });
      return ok(undefined);
    }
    ctx.log.warn({ ...logged, status: 'failure' });
    return err(
      new EmailSendError(
        outcome.result === 'refused'
          ? 'notification-service refused the email'
          : 'notification-service gave no answer for the email',
        outcome.code,
        outcome.result === 'unknown',
      ),
    );
  }
}

/**
 * Sends one batch of emails one by one. After the first send that reached no
 * verdict, the rest fail at once instead of each waiting out its own time limit.
 */
export class BatchEmailTransport extends EmailTransportBase {
  private readonly inner: EmailTransportBase;
  private failedFast = false;

  constructor(inner: EmailTransportBase) {
    super();
    this.inner = inner;
  }

  override async send(email: PortalEmail, ctx: SendContext): Promise<Result<void, EmailSendError>> {
    if (this.failedFast) {
      return err(
        new EmailSendError(
          'not sent: an earlier email in the batch got no answer',
          'skipped_after_no_verdict',
          true,
        ),
      );
    }
    const sent = await this.inner.send(email, ctx);
    if (!sent.success && sent.error.noVerdict) this.failedFast = true;
    return sent;
  }
}

/**
 * Describes an email to one recipient from the vars both forms are built from.
 *
 * @param render - Today's renderer, for the mailer.
 * @param content - The matching builder in `values.ts`, for notification-service.
 */
export function emailTo<V>(
  to: string,
  vars: V,
  render: (v: V) => RenderedEmail,
  content: (v: V) => NotifyContent,
): PortalEmail {
  return {
    mail: () => ({ to, ...render(vars) }),
    event: () => ({ to: { email: to }, ...content(vars) }),
  };
}

let transport: EmailTransportBase | undefined;

/**
 * Returns the transport `EMAIL_TRANSPORT` selects.
 *
 * @throws {ConfigError} With `ns`, when a setting {@link assertEmailTransportConfig} checks is missing.
 */
export function getEmailTransport(): EmailTransportBase {
  transport ??=
    config.EMAIL_TRANSPORT === 'ns' ? buildNotifyTransport() : new MailerEmailTransport();
  return transport;
}

/** Test helper; injects a transport, or `null` to build from config again. */
export function _setEmailTransport(t: EmailTransportBase | null): void {
  transport = t ?? undefined;
}

/** The most `cc` addresses notification-service takes on one email. */
const NS_MAX_CC = 10;

/**
 * notification-service's attachment limits. They are not visible to the API,
 * so they are fixed here and checked against the support form's limits at boot.
 */
const NS_MAX_ATTACHMENT_FILES = 3;
const NS_MAX_ATTACHMENT_BYTES = 5 * 1024 * 1024;

/** The settings the `ns` path reads. */
export type EmailTransportConfig = Pick<
  Config,
  | 'EMAIL_TRANSPORT'
  | 'NOTIFICATION_SERVICE_ENDPOINT'
  | 'NOTIFY_CLIENT_ID'
  | 'NOTIFY_CLIENT_SECRET'
  | 'NOTIFY_TIMEOUT_MS'
  | 'NOTIFY_SEND_BUDGET_MS'
>;

/** What the `ns` path needs to reach notification-service. */
interface NotifyConnection {
  endpoint: string;
  clientSecret: string;
  keycloakUrl: string;
  keycloakRealm: string;
}

/** Reads the connection settings, or names every one that is missing. */
function notifyConnection(c: EmailTransportConfig): Result<NotifyConnection, string[]> {
  const endpoint = c.NOTIFICATION_SERVICE_ENDPOINT;
  const clientSecret = c.NOTIFY_CLIENT_SECRET;
  const keycloakUrl = process.env.KEYCLOAK_URL;
  const keycloakRealm = process.env.KEYCLOAK_REALM;
  if (endpoint && clientSecret && keycloakUrl && keycloakRealm) {
    return ok({ endpoint, clientSecret, keycloakUrl, keycloakRealm });
  }
  return err(
    [
      endpoint ? null : 'NOTIFICATION_SERVICE_ENDPOINT',
      clientSecret ? null : 'NOTIFY_CLIENT_SECRET',
      keycloakUrl ? null : 'KEYCLOAK_URL',
      keycloakRealm ? null : 'KEYCLOAK_REALM',
    ].flatMap((name) => (name ? [`${name} is not set`] : [])),
  );
}

/** Support settings that notification-service would refuse. Never names an address. */
function supportProblems(): string[] {
  const problems: string[] = [];
  const to = supportEmail();
  if (to) {
    const recipients = splitSupportRecipients(to, supportCc());
    if (![recipients.to, ...recipients.cc].every((a) => NotifyAddressSchema.safeParse(a).success)) {
      problems.push('SUPPORT_EMAIL or SUPPORT_CC_EMAIL holds an invalid address');
    }
    if (recipients.cc.length > NS_MAX_CC) {
      problems.push(`support email has more than ${NS_MAX_CC} cc addresses`);
    }
  }
  const limits = supportAttachmentLimits();
  if (limits.maxFiles > NS_MAX_ATTACHMENT_FILES) {
    problems.push(`SUPPORT_ATTACHMENT_MAX_FILES is above ${NS_MAX_ATTACHMENT_FILES}`);
  }
  if (limits.maxTotalBytes > NS_MAX_ATTACHMENT_BYTES) {
    problems.push(`SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES is above ${NS_MAX_ATTACHMENT_BYTES}`);
  }
  return problems;
}

/**
 * Checks at boot that `EMAIL_TRANSPORT=ns` can send: the connection settings
 * are set, and the support addresses and attachment limits are ones
 * notification-service accepts. Does nothing with `mailer`.
 *
 * @throws {ConfigError} Naming every problem found.
 */
export function assertEmailTransportConfig(c: EmailTransportConfig = config): void {
  if (c.EMAIL_TRANSPORT !== 'ns') return;
  const connection = notifyConnection(c);
  const problems = [...(connection.success ? [] : connection.error), ...supportProblems()];
  if (problems.length > 0) {
    throw new ConfigError(`EMAIL_TRANSPORT=ns: ${problems.join('; ')}`, {
      code: 'EMAIL_TRANSPORT_CONFIG_INVALID',
    });
  }
}

/** Builds the notification-service transport from config. */
function buildNotifyTransport(c: EmailTransportConfig = config): NotifyEmailTransport {
  const connection = notifyConnection(c);
  if (!connection.success) {
    throw new ConfigError(`EMAIL_TRANSPORT=ns: ${connection.error.join('; ')}`, {
      code: 'EMAIL_TRANSPORT_CONFIG_INVALID',
    });
  }
  const { endpoint, clientSecret, keycloakUrl, keycloakRealm } = connection.value;
  const client = new NotificationClient({
    baseUrl: endpoint,
    tokens: new KeycloakClientCredentialsTokenProvider({
      baseUrl: keycloakUrl,
      realm: keycloakRealm,
      clientId: c.NOTIFY_CLIENT_ID,
      clientSecret,
      timeoutMs: c.NOTIFY_TIMEOUT_MS,
    }),
    timeoutMs: c.NOTIFY_TIMEOUT_MS,
  });
  return new NotifyEmailTransport(client, c.NOTIFY_SEND_BUDGET_MS);
}
