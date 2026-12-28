/**
 * Campaign email channel in `@aggregator-dpg/worker`.
 *
 * Runs one `email` job: decrypt the open recipients (only the contact fields
 * the template uses), build each message, send with bounded concurrency, and
 * write each recipient's status. `index.ts` owns the job lifecycle.
 *
 * With the mailer the Markdown is rendered to HTML and text. With
 * notification-service the body is sent as plain text, which NS escapes and frames.
 *
 * A retry skips items already `sent`. With the mailer, a crash between the
 * send and the `sent` write means that recipient is emailed again: SMTP and SES
 * have no idempotency key. notification-service gets one key per recipient,
 * so it replays an email it already accepted instead of sending it again.
 * Unlike export, there is no job-level `notified_at` guard: a partly sent job
 * resumes per recipient.
 *
 * Decrypted items are not marked `resolved`; `sent` is the only success status.
 * Never logs PII.
 */
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { ConfigError, type BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type {
  SignalStackFetchDecryptedProfilesQuery,
  SignalStackDecryptedProfiles,
  SignalStackDecryptedProfileRow,
} from '@aggregator-dpg/signalstack-writer/interface';
import type { SendInput, SendOk, MailerResult } from '@aggregator-dpg/mailer/interface';
import { notifyLogFields, sendNotification } from '@aggregator-dpg/notification-client';
import type { AggregatorEventType } from '@aggregator-dpg/ns-contracts/interface';
import {
  placeholderValues,
  requiredContactFields,
  substitute,
  unknownPlaceholders,
  type ContactField,
  type PlaceholderValues,
} from '@aggregator-dpg/campaign-template';
import { emailContentSchema, type EmailContent } from '@aggregator-dpg/campaign-template/content';
import { toPlainText } from '@aggregator-dpg/campaign-template/plain-text';
import { renderEmail } from '@aggregator-dpg/campaign-template/render';
import { TERMINAL_ITEM_STATUSES, type ProcessingJob } from '../campaign-job-client.js';
import type {
  CampaignJobDeps,
  EmailSender,
  NotifyChannel,
  NotifyLogFields,
  RunnableJob,
} from './index.js';
import { chunkArray } from './util.js';

/** Email-channel collaborators (decrypt + sender). */
export type EmailCollaborators = EmailSender & {
  fetchDecryptedProfiles: (
    q: SignalStackFetchDecryptedProfilesQuery,
  ) => Promise<Result<SignalStackDecryptedProfiles, BaseError>>;
};

/** The message the caller submitted (the job row's `content` block). */
export interface EmailTemplate {
  subject: string;
  bodyMarkdown: string;
  replyTo?: string;
}

/**
 * Runs the email channel for one job.
 *
 * @param job - The job to process (`job.channel === 'email'`).
 * @param deps - Injected job-client, email collaborators, config, logger.
 * @throws {Error} If `deps.email` is not set, or decrypt or sending fails transiently.
 *   Invalid stored `content` fails the items instead of throwing.
 */
export async function runEmailForJob(job: RunnableJob, deps: CampaignJobDeps): Promise<void> {
  const email = deps.email;
  if (!email) throw new Error('campaign email collaborators not wired');

  const base = {
    operation: 'campaign.email',
    job_id: job.id,
    org_id: job.orgId,
    requested: job.items.length,
  };
  const start = Date.now();

  const content = await resolveStoredContent(job, deps, base);
  if (!content) return;

  const open = job.items.filter((i) => !TERMINAL_ITEM_STATUSES.includes(i.status));
  if (open.length === 0) {
    deps.log.info({
      ...base,
      status: 'skipped',
      reason: 'all_items_terminal',
      latency_ms: Date.now() - start,
    });
    return;
  }

  const rows = await decryptEmailItems(
    job,
    deps,
    email,
    content,
    open.map((i) => i.itemId),
  );
  if (rows.length === 0) {
    // Nothing to email.
    deps.log.warn({
      ...base,
      status: 'skipped',
      reason: 'no_resolvable_items',
      latency_ms: Date.now() - start,
      sent: 0,
    });
    return;
  }

  const loop: EmailSendLoopDeps = {
    concurrency: deps.config.emailSendConcurrency,
    stopOnTransient: !isFinalAttempt(deps.attempt),
    markRecipient: (itemId, status, detail) =>
      deps.client.markItem(job.id, itemId, status, detail?.reason, detail?.providerRef),
    // Keeps a long batch from being marked `stalled` by the watchdog.
    heartbeat: () => deps.client.heartbeat(job.id),
    log: deps.log,
  };
  const summary = await sendCampaignEmails(
    rows,
    {
      subject: content.subject,
      bodyMarkdown: content.body_markdown,
      ...(content.reply_to ? { replyTo: content.reply_to } : {}),
    },
    'sendMail' in email
      ? { ...loop, sendMail: email.sendMail }
      : {
          ...loop,
          notify: email.notify,
          jobId: job.id,
          ...(job.requestId ? { correlationId: job.requestId } : {}),
        },
  );
  await deps.client.heartbeat(job.id);

  // Transient send errors throw while attempts remain, so the retry resends
  // to open items only.
  await settleTransientFailures(job, deps, base, summary, start);

  const failed = summary.failed + summary.transient.length;
  deps.log.info({
    ...base,
    status: failed > 0 ? 'partial' : 'success',
    latency_ms: Date.now() - start,
    sent: summary.sent,
    skipped_no_contact: summary.skippedNoContact,
    failed,
  });
}

/**
 * Re-validates the `content` block persisted on the job row.
 *
 * Applies the same schema and placeholder checks as the API. A failure will
 * not change on retry, so every open item is marked `failed`.
 *
 * @param job - The job being processed.
 * @param deps - Injected client + logger.
 * @param base - Shared log fields for this job.
 * @returns The validated content, or `null` when invalid (items already failed).
 */
async function resolveStoredContent(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  base: Record<string, unknown>,
): Promise<EmailContent | null> {
  const parsed = emailContentSchema.safeParse(job.content);
  const unknownTokens = parsed.success
    ? unknownPlaceholders(parsed.data.subject, parsed.data.body_markdown)
    : [];
  if (parsed.success && unknownTokens.length === 0) return parsed.data;

  deps.log.error({
    ...base,
    status: 'failure',
    step: 'content',
    reason: 'invalid_email_content',
    error: parsed.success
      ? `unknown_placeholders:${unknownTokens.join(',')}`
      : parsed.error.issues.map((i) => i.path.join('.')).join(','),
  });
  for (const item of job.items) {
    if (!TERMINAL_ITEM_STATUSES.includes(item.status)) {
      await deps.client.markItem(job.id, item.itemId, 'failed', 'invalid_email_content');
    }
  }
  return null;
}

/**
 * Decides what a transient send failure means for this attempt.
 *
 * While attempts remain it throws, so BullMQ retries the open recipients.
 * On the last attempt it marks them `failed`.
 *
 * An unknown retry position counts as the last attempt, so no item is left
 * `pending` without a reason.
 *
 * @param job - The job being processed.
 * @param deps - Injected client, logger and retry position.
 * @param base - Shared log fields for this job.
 * @param summary - The send loop's outcome tally.
 * @param start - Job start timestamp, for the latency field.
 * @throws {Error} When transient failures remain and attempts are left.
 */
async function settleTransientFailures(
  job: ProcessingJob,
  deps: CampaignJobDeps,
  base: Record<string, unknown>,
  summary: EmailSendSummary,
  start: number,
): Promise<void> {
  if (summary.transient.length === 0) return;

  const attempt = deps.attempt;
  if (!isFinalAttempt(attempt)) {
    deps.log.warn({
      ...base,
      status: 'failure',
      reason: 'transient_send_errors',
      latency_ms: Date.now() - start,
      sent: summary.sent,
      transient: summary.transient.length,
      attempt: attempt?.attempt,
      max_attempts: attempt?.maxAttempts,
    });
    throw new Error(
      `campaign email: ${summary.transient.length} recipient(s) failed transiently, retrying the job`,
    );
  }

  // Out of attempts: mark them failed with the error code.
  for (const t of summary.transient) {
    await deps.client.markItem(job.id, t.itemId, 'failed', t.code);
  }
}

/** Whether this is the job's last attempt; an unknown retry position counts as the last. */
function isFinalAttempt(attempt: CampaignJobDeps['attempt']): boolean {
  return attempt === undefined || attempt.attempt >= attempt.maxAttempts;
}

/**
 * Decrypts the job's open items in chunks and bumps the heartbeat per chunk.
 *
 * Unowned ids are marked `skipped_not_owned`. Only `email` plus the contact
 * fields the template uses are requested.
 *
 * @param job - The job being processed.
 * @param deps - Injected collaborators (client, config, logger).
 * @param email - The email collaborators (already null-checked by the caller).
 * @param content - The validated message, whose placeholders drive the projection.
 * @param openItemIds - The job's still-open item ids, decided by the caller.
 * @returns The resolved profile rows (owned items only).
 * @throws {Error} On a profile read failure, or when the response has no contact block.
 */
async function decryptEmailItems(
  job: RunnableJob,
  deps: CampaignJobDeps,
  email: EmailCollaborators,
  content: EmailContent,
  openItemIds: string[],
): Promise<SignalStackDecryptedProfileRow[]> {
  const contact: ContactField[] = [
    ...new Set<ContactField>([
      'email',
      ...requiredContactFields(content.subject, content.body_markdown),
    ]),
  ];
  const resolvedRows: SignalStackDecryptedProfileRow[] = [];

  for (const chunk of chunkArray(openItemIds, deps.config.decryptChunk)) {
    const query: SignalStackFetchDecryptedProfilesQuery = {
      ...job.caller,
      itemIds: chunk,
      // Contact fields only, no item_state.
      fields: [],
      contact,
      ...(job.requestId ? { requestId: job.requestId } : {}),
    };
    const result = await email.fetchDecryptedProfiles(query);
    if (!result.success) {
      throw new Error(
        `campaign email decrypt failed: ${result.error.code}: ${result.error.message}`,
      );
    }
    const { profiles, skipped } = result.value;

    if (profiles.length > 0 && !profiles.some((p) => p.contact !== undefined)) {
      throw new Error(
        'campaign email profile read returned no contact block — Signals GET /items did not reveal contact (reveal=contact needs profiles.view_pii)',
      );
    }

    // No `resolved` mark: `sent` is this channel's only success write.
    resolvedRows.push(...profiles);
    for (const missing of skipped) {
      // The org does not own this item. Skips do not make the job `partial`.
      await deps.client.markItem(job.id, missing, 'skipped_not_owned', 'not_owned_by_org');
    }

    // Fail any id missing from both lists, so it does not stay `pending`.
    const accounted = new Set([...profiles.map((p) => p.item_id), ...skipped]);
    for (const id of chunk) {
      if (!accounted.has(id)) {
        await deps.client.markItem(job.id, id, 'failed', 'decrypt_missing');
      }
    }

    await deps.client.heartbeat(job.id);
  }
  return resolvedRows;
}

/** Per-recipient outcome the caller persists as the item's terminal status. */
export type EmailRecipientStatus = 'sent' | 'skipped_no_contact' | 'failed';

/**
 * Mailer error codes that will not succeed on retry. All others are transient.
 */
const PERMANENT_SEND_ERRORS: ReadonlySet<string> = new Set(['INVALID_RECIPIENT']);

/** How many recipients to send between watchdog heartbeats inside the loop. */
const HEARTBEAT_EVERY = 25;

/** Collaborators for the send loop, whichever transport sends. */
interface EmailSendLoopDeps {
  /** How many recipients to send in parallel (`EMAIL_SEND_CONCURRENCY`). */
  concurrency: number;
  /**
   * Start no new recipient after the first transient failure, because the job
   * will be retried. Otherwise each remaining send would wait out its own time limit.
   */
  stopOnTransient?: boolean;
  /** Beats the job's watchdog heartbeat periodically during a long batch. */
  heartbeat?: () => Promise<void>;
  /**
   * Records one recipient's terminal outcome. `providerRef` is the mailer's
   * message id or notification-service's event id, present only on `sent`.
   */
  markRecipient: (
    itemId: string,
    status: EmailRecipientStatus,
    detail?: { reason?: string; providerRef?: string },
  ) => Promise<void>;
  log: { info(obj: object): void };
}

/** Send-loop collaborators for the aggregator mailer. */
export interface EmailSendDeps extends EmailSendLoopDeps {
  sendMail: (input: SendInput) => Promise<MailerResult<SendOk>>;
}

/** Send-loop collaborators for notification-service. */
export interface NotifyEmailSendDeps extends EmailSendLoopDeps {
  notify: NotifyChannel;
  /** Part of each recipient's idempotency key, so a job retry reuses it. */
  jobId: string;
  /** Sent as `correlation_id`. */
  correlationId?: string;
}

/** Tally of the loop's outcomes, for the caller's summary log. */
export interface EmailSendSummary {
  sent: number;
  skippedNoContact: number;
  /** Recipients that failed permanently. */
  failed: number;
  /**
   * Recipients whose send failed transiently. Not written here; the caller
   * decides whether to retry or mark them `failed`.
   */
  transient: Array<{ itemId: string; code: string }>;
}

/**
 * Builds and sends the campaign message to every supplied recipient row.
 *
 * A permanent failure does not stop the batch. With `stopOnTransient`, the
 * first transient failure does: sends in flight finish and are recorded, and
 * recipients not started stay open for the job retry.
 *
 * @param rows - Decrypted profile rows to email (already ownership-scoped).
 * @param template - Subject / Markdown body / optional Reply-To.
 * @param deps - Sender, send concurrency, per-recipient reporter, logger.
 * @returns The outcome tally across all recipients.
 * @throws {ConfigError} When notification-service refuses the worker's own setup;
 *   no further recipient is sent and the job retries.
 */
export async function sendCampaignEmails(
  rows: readonly SignalStackDecryptedProfileRow[],
  template: EmailTemplate,
  deps: EmailSendDeps | NotifyEmailSendDeps,
): Promise<EmailSendSummary> {
  const summary: EmailSendSummary = { sent: 0, skippedNoContact: 0, failed: 0, transient: [] };
  const deliver =
    'sendMail' in deps ? mailerDelivery(template, deps) : notifyDelivery(template, deps);
  let done = 0;

  const stop = () => deps.stopOnTransient === true && summary.transient.length > 0;
  await mapWithConcurrency([...rows], deps.concurrency, stop, async (profile) => {
    const email = profile.contact?.email?.value ?? '';
    let status: EmailRecipientStatus;
    let notified: NotifyLogFields | undefined;

    if (!email) {
      // No email address on file.
      summary.skippedNoContact += 1;
      status = 'skipped_no_contact';
      await deps.markRecipient(profile.item_id, status, { reason: 'no_email_address' });
    } else {
      const delivery = await deliver(
        email,
        profile.item_id,
        placeholderValues({
          name: profile.contact?.name?.value ?? null,
          email: profile.contact?.email?.value ?? null,
          phone: profile.contact?.phone?.value ?? null,
        }),
      );
      notified = delivery.notified;
      if (delivery.status === 'sent') {
        summary.sent += 1;
        status = 'sent';
        await deps.markRecipient(profile.item_id, status, { providerRef: delivery.providerRef });
      } else if (delivery.status === 'failed') {
        summary.failed += 1;
        status = 'failed';
        await deps.markRecipient(profile.item_id, status, { reason: delivery.reason });
      } else {
        // Transient: leave the item open for the caller to decide.
        summary.transient.push({ itemId: profile.item_id, code: delivery.code });
        status = 'failed';
      }
    }

    // Log item_id and status only, never the address.
    deps.log.info({
      operation: 'campaign.email.recipient',
      item_id: profile.item_id,
      status,
      ...notified,
    });

    done += 1;
    if (deps.heartbeat && done % HEARTBEAT_EVERY === 0) await deps.heartbeat();
  });

  return summary;
}

/**
 * One recipient's send result. `failed` is permanent; `transient` may succeed
 * on a job retry. Reasons and codes are safe to store and return by the poll API.
 */
type Delivery = (
  | { status: 'sent'; providerRef: string }
  | { status: 'failed'; reason: string }
  | { status: 'transient'; code: string }
) & { notified?: NotifyLogFields };

type Deliver = (to: string, itemId: string, values: PlaceholderValues) => Promise<Delivery>;

/** Renders the Markdown to HTML and text, and sends it through the mailer. */
function mailerDelivery(template: EmailTemplate, deps: EmailSendDeps): Deliver {
  return async (to, _itemId, values) => {
    let rendered;
    try {
      rendered = renderEmail({
        subject: template.subject,
        bodyMarkdown: template.bodyMarkdown,
        values,
      });
    } catch {
      // A retry would fail the same way. The error text is not stored because
      // it can quote the template.
      return { status: 'failed', reason: 'render_failed' };
    }

    const res = await deps.sendMail({
      to,
      subject: rendered.subject,
      html: rendered.html,
      text: rendered.text,
      ...(template.replyTo ? { replyTo: template.replyTo } : {}),
    });
    if (res.ok) return { status: 'sent', providerRef: res.value.messageId };
    // Store only the code. The provider message can contain the address,
    // and this reason is returned by the poll API.
    if (PERMANENT_SEND_ERRORS.has(res.error.code)) {
      return { status: 'failed', reason: res.error.code };
    }
    return { status: 'transient', code: res.error.code };
  };
}

const CAMPAIGN_EVENT_TYPE: AggregatorEventType = 'aggregator.campaign.message';

/** Sent when the subject is empty after substitution; NS treats an empty value as missing. */
const EMPTY_SUBJECT = '(no subject)';

/** Sent when the body is empty after substitution. */
const EMPTY_BODY = '—';

/** Item reason when notification-service gave no verdict on the last attempt; it may still have sent. */
const OUTCOME_UNKNOWN = 'ns_outcome_unknown';

/**
 * Sends the subject and plain-text body as an `aggregator.campaign.message`
 * event. The Markdown becomes text before values are substituted, so a value
 * is never read as Markdown.
 */
function notifyDelivery(template: EmailTemplate, deps: NotifyEmailSendDeps): Deliver {
  return async (to, itemId, values) => {
    let subject;
    let body;
    try {
      subject = substitute(template.subject, values).trim();
      body = substitute(toPlainText(template.bodyMarkdown), values).trim();
    } catch {
      // A retry would fail the same way. The error text can quote the template.
      return { status: 'failed', reason: 'render_failed' };
    }

    const outcome = await sendNotification(
      {
        event_type: CAMPAIGN_EVENT_TYPE,
        to: { email: to },
        variables: { subject: subject || EMPTY_SUBJECT, body: body || EMPTY_BODY },
        priority: 'bulk',
        idempotency_key: `aggregator:campaign:${deps.jobId}:${itemId}`,
        ...(deps.correlationId ? { correlation_id: deps.correlationId } : {}),
        ...(template.replyTo ? { reply_to: template.replyTo } : {}),
      },
      { client: deps.notify.client, budgetMs: deps.notify.budgetMs },
    );
    const notified = notifyLogFields(CAMPAIGN_EVENT_TYPE, outcome);
    switch (outcome.result) {
      case 'accepted':
        return { status: 'sent', providerRef: outcome.notification_event_id, notified };
      case 'unknown':
        return { status: 'transient', code: OUTCOME_UNKNOWN, notified };
      case 'refused':
        // The worker's own setup is wrong: fix it and retry rather than fail
        // every recipient for good.
        if (outcome.kind === 'configuration') {
          throw new ConfigError(
            `notification-service refused the campaign email: ${outcome.code}`,
            { code: 'NOTIFY_CONFIGURATION_REFUSED', details: notified },
          );
        }
        return { status: 'failed', reason: `ns_${outcome.code}`, notified };
    }
  };
}

/**
 * Runs `fn` over `items` with at most `limit` in flight at once.
 *
 * No further item starts once `stop()` is true or after the first rejection.
 * It rejects with that error once the items already in flight have finished.
 */
async function mapWithConcurrency<T>(
  items: T[],
  limit: number,
  stop: () => boolean,
  fn: (item: T) => Promise<void>,
): Promise<void> {
  let cursor = 0;
  let failure: { error: unknown } | undefined;
  const runners = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    while (cursor < items.length && !failure && !stop()) {
      const index = cursor;
      cursor += 1;
      try {
        await fn(items[index]!);
      } catch (error) {
        failure ??= { error };
      }
    }
  });
  await Promise.all(runners);
  if (failure) throw failure.error;
}
