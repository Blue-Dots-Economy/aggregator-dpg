import { describe, expect, it } from 'vitest';
import { err } from '@aggregator-dpg/shared-primitives/result';
import { NotifyTransportError } from '../interface.js';
import { sendNotification } from '../send-notification.js';
import { NotificationClientFake, buildNotifyEvent } from '../testing.js';

describe('NotificationClientFake', () => {
  it('records each event and answers queued results before accepting', async () => {
    const client = new NotificationClientFake();
    const failure = err(new NotifyTransportError('down'));
    client.enqueue(failure);

    expect(await client.send(buildNotifyEvent())).toEqual(failure);
    expect(await client.send(buildNotifyEvent({ correlation_id: 'req-2' }))).toEqual({
      success: true,
      value: {
        ok: true,
        status: 202,
        body: { notification_event_id: 'fake-event-2', correlation_id: 'req-2' },
      },
    });
    expect(client.sent).toHaveLength(2);
  });

  it('drives sendNotification without a network', async () => {
    const client = new NotificationClientFake();
    const event = buildNotifyEvent();

    expect(
      await sendNotification(
        { ...event, to: { email: 'a@example.org' }, idempotency_key: 'k' },
        { client },
      ),
    ).toEqual({
      result: 'accepted',
      status: 202,
      notification_event_id: 'fake-event-1',
    });
  });
});
