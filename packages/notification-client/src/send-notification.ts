/** `sendNotification`, how the API and worker send through notification-service, in the notification-client package. */

import { z } from 'zod';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import {
  NotifyNotConfiguredError,
  NotifyTokenRefusedError,
  type NotificationClientBase,
  type NotifyErrorKind,
  type NotifyEvent,
  type NotifyResult,
  type NotifySendError,
} from './interface.js';

/** Every send carries a key, so a retry is replayed by NS rather than sent twice. */
export type SendNotificationEvent = Omit<NotifyEvent, 'to' | 'idempotency_key'> & {
  to: { email: string };
  idempotency_key: string;
};

export type NotifyOutcome =
  | { result: 'accepted'; status: number; notification_event_id: string }
  | { result: 'refused'; code: string; kind: NotifyErrorKind; status?: number }
  | { result: 'unknown'; code: string; status?: number };

export interface SendNotificationOptions {
  client: NotificationClientBase;
  /** Covers the token, the post, the 401 refresh, the retries and their waits. */
  budgetMs?: number;
}

export const DEFAULT_SEND_BUDGET_MS = 15_000;

/** Why an attempt is retried. Each reason earns at most one retry per send. */
type Retry = 'after_backoff' | 'after_wait';

const RETRY_DELAY_MS: Record<Retry, number> = {
  /** Backoff before retrying a send that got no verdict or a 5xx. */
  after_backoff: 250,
  /** Time given to NS's earlier claim on the same key to finish. */
  after_wait: 1_000,
};

/**
 * Who is blamed for a 4xx that NS gave no `kind` for. The request itself is at
 * fault for these; any other 4xx means a wrong endpoint, path or credentials.
 */
const CALLER_STATUSES: ReadonlySet<number> = new Set([400, 409, 413, 422]);

/** NS's `to.email` rule; applied to `cc` and `reply_to` too, which is stricter than NS. */
export const NotifyAddressSchema = z.email().max(254);

type Step = { outcome: NotifyOutcome; retry?: Retry };

/**
 * Sends one event and reports `accepted`, `refused` (retrying cannot help) or
 * `unknown` (no verdict; NS may still have accepted it).
 */
export async function sendNotification(
  event: SendNotificationEvent,
  options: SendNotificationOptions,
): Promise<NotifyOutcome> {
  if (!hasValidAddresses(event)) {
    return { result: 'refused', code: 'invalid_recipient', kind: 'caller' };
  }

  const budget = new AbortController();
  const timer = setTimeout(() => budget.abort(), options.budgetMs ?? DEFAULT_SEND_BUDGET_MS);
  try {
    const used = new Set<Retry>();
    let step = await attempt(options.client, event, budget.signal);
    while (step.retry && !used.has(step.retry)) {
      used.add(step.retry);
      await Promise.race([delay(RETRY_DELAY_MS[step.retry]), whenAborted(budget.signal)]);
      step = await attempt(options.client, event, budget.signal);
    }
    return step.outcome;
  } catch {
    // Only a wait rejects, and only when the budget runs out.
    return { result: 'unknown', code: 'budget_exhausted' };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * The fields a caller may log for a send. Never add an address, variable value or token.
 * NS's HTTP status is `http_status`, so it never clashes with the log's own `status` field.
 */
export function notifyLogFields(eventType: string, outcome: NotifyOutcome) {
  return {
    event_type: eventType,
    notify_result: outcome.result,
    ...(outcome.status !== undefined ? { http_status: outcome.status } : {}),
    ...(outcome.result === 'accepted'
      ? { notification_event_id: outcome.notification_event_id }
      : { error: outcome.code }),
    ...(outcome.result === 'refused' ? { kind: outcome.kind } : {}),
  };
}

function hasValidAddresses(event: SendNotificationEvent): boolean {
  const addresses = [
    event.to.email,
    ...(event.cc ?? []),
    ...(event.reply_to === undefined ? [] : [event.reply_to]),
  ];
  return addresses.every((address) => NotifyAddressSchema.safeParse(address).success);
}

async function attempt(
  client: NotificationClientBase,
  event: SendNotificationEvent,
  signal: AbortSignal,
): Promise<Step> {
  let sent: Result<NotifyResult, NotifySendError>;
  try {
    sent = await Promise.race([client.send(event, { signal }), whenAborted(signal)]);
  } catch {
    return {
      outcome: {
        result: 'unknown',
        code: signal.aborted ? 'budget_exhausted' : 'unexpected_error',
      },
    };
  }
  if (sent.success) return classify(sent.value);
  if (sent.error instanceof NotifyTokenRefusedError) {
    return { outcome: { result: 'refused', code: 'token_refused', kind: 'configuration' } };
  }
  if (sent.error instanceof NotifyNotConfiguredError) {
    return { outcome: { result: 'refused', code: 'not_configured', kind: 'configuration' } };
  }
  return { outcome: { result: 'unknown', code: 'transport_error' }, retry: 'after_backoff' };
}

function classify(res: NotifyResult): Step {
  if (res.ok) {
    return {
      outcome: {
        result: 'accepted',
        status: res.status,
        notification_event_id: res.body.notification_event_id,
      },
    };
  }
  const { status, error } = res;
  if (status === 409 && error === 'idempotency_in_progress') {
    return { outcome: { result: 'unknown', code: error, status }, retry: 'after_wait' };
  }
  if (status >= 500) {
    return { outcome: { result: 'unknown', code: error, status }, retry: 'after_backoff' };
  }
  // A 401 here already follows the client's one token refresh.
  const kind = res.kind ?? (CALLER_STATUSES.has(status) ? 'caller' : 'configuration');
  return { outcome: { result: 'refused', code: error, kind, status } };
}

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function whenAborted(signal: AbortSignal): Promise<never> {
  return new Promise((_, reject) => {
    if (signal.aborted) reject(signal.reason);
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
}
