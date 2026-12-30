/**
 * Unit tests for the owner notices sent through notification-service (`@aggregator-dpg/api`):
 * the admin-action email and both branches of the known-as email.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import pino from 'pino';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import {
  DisabledNotificationClient,
  NotifyTransportError,
} from '@aggregator-dpg/notification-client';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import { notifyOwnerOfAdminAction, notifyOwnerOfParentAction } from './console-shared.js';
import { buildAdminActor } from '../services/auth/actor/index.js';
import { buildOrganisation } from '../services/organisation-store/index.js';
import {
  BatchEmailTransport,
  NotifyEmailTransport,
  _setEmailTransport,
  emailTo,
} from '../services/notify/transport.js';

const ctx = { log: pino({ level: 'silent' }), requestId: 'req-console' };
const CONSOLE_URL = 'http://localhost:3000/console';

const networkAdmin = buildAdminActor({
  orgs: [{ id: 'root', orgType: 'network_facilitator', relation: 'owner' }],
});
const parentOwner = buildAdminActor({ userId: 'parent-owner' });

describe('owner notices through notification-service', () => {
  let notify: NotificationClientFake;

  beforeEach(() => {
    notify = new NotificationClientFake();
    _setEmailTransport(new NotifyEmailTransport(notify, 15_000));
  });

  afterEach(() => {
    _setEmailTransport(null);
  });

  it('sends the admin action to the org owner', async () => {
    const org = buildOrganisation({ displayName: 'Alpha', ownerEmail: 'a@a.org' });
    await notifyOwnerOfAdminAction(networkAdmin, org, 'invited users', ctx);
    expect(notify.sent).toEqual([
      expect.objectContaining({
        event_type: 'aggregator.org.admin_action',
        to: { email: 'a@a.org' },
        correlation_id: 'req-console',
        variables: { orgName: 'Alpha', action: 'invited users', consoleUrl: CONSOLE_URL },
      }),
    ]);
  });

  it('sends an empty org name and action as a dash', async () => {
    const org = buildOrganisation({ displayName: '', ownerEmail: 'a@a.org' });
    await notifyOwnerOfAdminAction(networkAdmin, org, '', ctx);
    expect(notify.sent[0]?.variables).toEqual({
      orgName: '—',
      action: '—',
      consoleUrl: CONSOLE_URL,
    });
  });

  it('sends known-as for an org with a parent', async () => {
    const org = buildOrganisation({
      displayName: 'Beta',
      ownerEmail: 'b@b.org',
      depth: 2,
      parentName: 'Alpha',
    });
    await notifyOwnerOfParentAction(parentOwner, org, ctx);
    expect(notify.sent).toEqual([
      expect.objectContaining({
        event_type: 'aggregator.org.known_as',
        to: { email: 'b@b.org' },
        variables: { orgName: 'Beta', parentName: 'Alpha', consoleUrl: CONSOLE_URL },
      }),
    ]);
  });

  it('sends the admin action for a top-level org', async () => {
    const org = buildOrganisation({ displayName: 'Alpha', ownerEmail: 'a@a.org', depth: 1 });
    await notifyOwnerOfParentAction(networkAdmin, org, ctx);
    expect(notify.sent).toEqual([
      expect.objectContaining({
        event_type: 'aggregator.org.admin_action',
        variables: {
          orgName: 'Alpha',
          action: 'changed what the organisation is known as',
          consoleUrl: CONSOLE_URL,
        },
      }),
    ]);
  });

  it('never throws when notification-service refuses the notice', async () => {
    notify.enqueue(ok({ ok: false, status: 403, error: 'forbidden' }));
    const org = buildOrganisation({ ownerEmail: 'a@a.org' });
    await expect(notifyOwnerOfAdminAction(networkAdmin, org, 'moved it', ctx)).resolves.toBe(
      undefined,
    );
  });

  it('never throws when the notification-service settings are not set', async () => {
    _setEmailTransport(new NotifyEmailTransport(new DisabledNotificationClient(), 15_000));
    const org = buildOrganisation({ ownerEmail: 'a@a.org' });
    await expect(notifyOwnerOfAdminAction(networkAdmin, org, 'moved it', ctx)).resolves.toBe(
      undefined,
    );
  });

  it('skips the notice when an earlier email in its batch got no answer', async () => {
    const batch = new BatchEmailTransport(new NotifyEmailTransport(notify, 15_000));
    notify.enqueue(
      err(new NotifyTransportError('timeout')),
      err(new NotifyTransportError('timeout')),
    );
    await batch.send(
      emailTo('new@x.org', { event_type: 'aggregator.invite.coordinator', variables: {} }),
      ctx,
    );
    const org = buildOrganisation({ ownerEmail: 'a@a.org' });

    await notifyOwnerOfAdminAction(networkAdmin, org, 'invited users', ctx, batch);

    expect(notify.sent.map((e) => e.event_type)).toEqual([
      'aggregator.invite.coordinator',
      'aggregator.invite.coordinator',
    ]);
  });
});
