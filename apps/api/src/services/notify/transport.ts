/**
 * How the API sends its emails (`@aggregator-dpg/api`): each email is an event
 * to notification-service. With `EMAIL_DISABLED` and no notification-service
 * settings every send is refused as a configuration problem.
 * {@link assertEmailTransportConfig} checks the settings at boot: it refuses a
 * missing setup unless email is explicitly disabled, and always refuses a
 * partial one.
 */

import { randomUUID } from 'node:crypto';
import type { FastifyBaseLogger } from 'fastify';
import {
  DisabledNotificationClient,
  NotifyAddressSchema,
  notifyLogFields,
  sendNotification,
  type NotificationClientBase,
  type SendNotificationEvent,
} from '@aggregator-dpg/notification-client';
import {
  notificationClientFromConfig,
  type NotifyClientState,
  type NotifyConfig,
} from '@aggregator-dpg/notification-client/config';
import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  config,
  supportAttachmentLimits,
  supportCc,
  supportEmail,
  type Config,
} from '../../config.js';
import { splitSupportRecipients, type NotifyContent } from './values.js';

/** A notification-service event before the transport adds the priority, correlation id and default key. */
export type PortalEmail = Omit<
  SendNotificationEvent,
  'idempotency_key' | 'priority' | 'correlation_id'
> & {
  /** Set when retries of the same request must reuse one key; otherwise one is generated. */
  idempotency_key?: string;
};

/** The request a send belongs to. */
export interface SendContext {
  log: FastifyBaseLogger;
  /** Sent to notification-service as `correlation_id`. */
  requestId: string;
}

/** An email that was not sent, or whose fate is not known. */
export class EmailSendError extends UpstreamError {
  /** notification-service's code. Safe to log. */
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

  /** Whether email is sent at all; false when the notification-service settings are not set. */
  abstract isEnabled(): boolean;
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

  override isEnabled(): boolean {
    return !(this.client instanceof DisabledNotificationClient);
  }

  override async send(email: PortalEmail, ctx: SendContext): Promise<Result<void, EmailSendError>> {
    const start = Date.now();
    const { idempotency_key: key, ...event } = email;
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
 * Those skipped emails are never sent, so their error has `noVerdict` false.
 */
export class BatchEmailTransport extends EmailTransportBase {
  private readonly inner: EmailTransportBase;
  private failedFast = false;

  constructor(inner: EmailTransportBase) {
    super();
    this.inner = inner;
  }

  override isEnabled(): boolean {
    return this.inner.isEnabled();
  }

  override async send(email: PortalEmail, ctx: SendContext): Promise<Result<void, EmailSendError>> {
    if (this.failedFast) {
      return err(
        new EmailSendError(
          'not sent: an earlier email in the batch got no answer',
          'skipped_after_no_verdict',
          false,
        ),
      );
    }
    const sent = await this.inner.send(email, ctx);
    if (!sent.success && sent.error.noVerdict) this.failedFast = true;
    return sent;
  }
}

/** Describes an email to one recipient from its event type and variables. */
export function emailTo(to: string, content: NotifyContent): PortalEmail {
  return { to: { email: to }, ...content };
}

let transport: EmailTransportBase | undefined;

/** Returns the API's transport, built from config on first use. */
export function getEmailTransport(): EmailTransportBase {
  transport ??= buildNotifyTransport();
  return transport;
}

/** Test helper; injects a transport, or `null` to build from config again. */
export function _setEmailTransport(t: EmailTransportBase | null): void {
  transport = t ?? undefined;
}

/** The most `cc` addresses notification-service takes on one email; fixed in its request schema. */
const NS_MAX_CC = 10;

/** The settings the transport reads. */
export type EmailTransportConfig = NotifyConfig &
  Pick<Config, 'NOTIFY_ATTACHMENT_MAX_FILES' | 'NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES'>;

/** The notification-service client, or why there is none. */
function notifyClient(c: EmailTransportConfig): NotifyClientState {
  return notificationClientFromConfig({
    ...c,
    KEYCLOAK_URL: process.env.KEYCLOAK_URL,
    KEYCLOAK_REALM: process.env.KEYCLOAK_REALM,
  });
}

/** Support settings that notification-service would refuse. Never names an address. */
function supportProblems(c: EmailTransportConfig): string[] {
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
  if (limits.maxFiles > c.NOTIFY_ATTACHMENT_MAX_FILES) {
    problems.push(
      `SUPPORT_ATTACHMENT_MAX_FILES is above NOTIFY_ATTACHMENT_MAX_FILES (${c.NOTIFY_ATTACHMENT_MAX_FILES})`,
    );
  }
  if (limits.maxTotalBytes > c.NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES) {
    problems.push(
      `SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES is above NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES (${c.NOTIFY_ATTACHMENT_MAX_TOTAL_BYTES})`,
    );
  }
  return problems;
}

/** Where the boot check reports that email is disabled. */
export interface BootLog {
  warn(obj: object, msg: string): void;
}

/**
 * Checks the email settings at boot. Without the notification-service
 * settings it refuses to boot, unless `EMAIL_DISABLED` is set: then it logs
 * that email is disabled and checks nothing else. `EMAIL_DISABLED` with a
 * notification-service setting set, or only some of the settings, also
 * refuses to boot. With all of them, it checks that the support addresses and
 * attachment limits are ones notification-service accepts.
 *
 * @param log - Receives the warning that email is disabled. It names settings, never values.
 * @throws {ConfigError} Naming the missing or conflicting settings, or the support settings NS would refuse.
 */
export function assertEmailTransportConfig(log: BootLog, c: EmailTransportConfig = config): void {
  const client = notifyClient(c);
  if (c.EMAIL_DISABLED && client.state !== 'disabled') {
    throw new ConfigError(
      'notification-service email: EMAIL_DISABLED is true but a notification-service setting is set. Unset EMAIL_DISABLED to send email, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET',
      { code: 'NOTIFY_CONFIG_CONFLICT' },
    );
  }
  if (client.state === 'disabled') {
    if (!c.EMAIL_DISABLED) {
      throw new ConfigError(
        `notification-service email: ${client.missing.join(', ')} not set. Set them, or set EMAIL_DISABLED=true to run with no email`,
        { code: 'NOTIFY_CONFIG_MISSING' },
      );
    }
    log.warn(
      { operation: 'config.checkEmailTransport', status: 'skipped', missing: client.missing },
      'email disabled: EMAIL_DISABLED is true',
    );
    return;
  }
  if (client.state === 'incomplete') {
    throw new ConfigError(
      `notification-service email: ${client.missing.join(', ')} not set. Set them, or unset NOTIFICATION_SERVICE_ENDPOINT and NOTIFY_CLIENT_SECRET and set EMAIL_DISABLED=true to run with no email`,
      { code: 'NOTIFY_CONFIG_INCOMPLETE' },
    );
  }
  const problems = supportProblems(c);
  if (problems.length > 0) {
    throw new ConfigError(`notification-service email: ${problems.join('; ')}`, {
      code: 'NOTIFY_CONFIG_INVALID',
    });
  }
}

/**
 * Builds the notification-service transport from config. Without the settings
 * its client refuses every send.
 */
function buildNotifyTransport(c: EmailTransportConfig = config): NotifyEmailTransport {
  const client = notifyClient(c);
  return new NotifyEmailTransport(
    client.state === 'configured' ? client.client : new DisabledNotificationClient(),
    c.NOTIFY_SEND_BUDGET_MS,
  );
}
