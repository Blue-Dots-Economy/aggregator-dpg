/** Testing fake for NotificationClientBase, in the notification-client package. */

import { ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  NotificationClientBase,
  type NotifyEvent,
  type NotifyResult,
  type NotifySendError,
} from './interface.js';

/**
 * In-memory fake for {@link NotificationClientBase}.
 *
 * Records every sent event. Answers with the results queued by `enqueue()`, in order,
 * and accepts every send after the queue is empty.
 */
export class NotificationClientFake extends NotificationClientBase {
  readonly sent: NotifyEvent[] = [];
  private readonly queued: Result<NotifyResult, NotifySendError>[] = [];

  /** Queues the results of the next `send()` calls. */
  enqueue(...results: Result<NotifyResult, NotifySendError>[]): void {
    this.queued.push(...results);
  }

  override async send(event: NotifyEvent): Promise<Result<NotifyResult, NotifySendError>> {
    this.sent.push(event);
    return (
      this.queued.shift() ??
      ok({
        ok: true,
        status: 202,
        body: {
          notification_event_id: `fake-event-${this.sent.length}`,
          correlation_id: event.correlation_id ?? 'fake-correlation',
        },
      })
    );
  }
}

/** Builds a valid email event with deterministic defaults. */
export function buildNotifyEvent(overrides: Partial<NotifyEvent> = {}): NotifyEvent {
  return {
    event_type: 'aggregator.test.event',
    to: { email: 'recipient@example.org' },
    variables: {},
    idempotency_key: 'aggregator:aggregator.test.event:1',
    ...overrides,
  };
}
