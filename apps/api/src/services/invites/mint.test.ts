/**
 * Unit tests for the coordinator-invite batch minter (#700).
 *
 * Covers every per-recipient outcome — invalid address, duplicate-in-batch, an
 * address that already has an account (own-org coordinator, another org's
 * coordinator, an org owner, the root / Default owner), the fresh-invite and
 * refresh paths, store failures, the DUPLICATE_PENDING create→find→refresh
 * race, and a failed delivery counting as not emailed — using the in-memory
 * stores and the fake notification-service client (fakes over mocks, per testing.md).
 *
 * @module @aggregator-dpg/api
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyBaseLogger } from 'fastify';
import pino from 'pino';
import {
  DisabledNotificationClient,
  NotifyTransportError,
  type NotifyResult,
} from '@aggregator-dpg/notification-client';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import { NotifyEmailTransport } from '../notify/transport.js';
import { UserStoreFake, buildCoordinator, _setUserStore } from '../user-store/index.js';
import {
  OrganisationStoreFake,
  buildOrganisation,
  _setOrganisationStore,
} from '../organisation-store/index.js';
import {
  RegistrationInvitesStoreFake,
  buildRegistrationInvite,
} from '../registration-invites-store/index.js';
import { _resetInviteTokenKey } from '../invite-token.js';
import { mintInviteBatch, type MintBatchDeps, type InviteRecipient } from './mint.js';

const log = pino({ level: 'silent' }) as unknown as FastifyBaseLogger;
const ORG_ID = '00000000-0000-0000-0000-0000000000aa';
const SEND_BUDGET_MS = 15_000;
const refused = () => ok<NotifyResult>({ ok: false, status: 400, error: 'invalid_request' });

describe('mintInviteBatch', () => {
  let invites: RegistrationInvitesStoreFake;
  let notify: NotificationClientFake;
  let coordStore: UserStoreFake;
  let orgStore: OrganisationStoreFake;

  beforeEach(() => {
    _resetInviteTokenKey();
    process.env.APPROVAL_TOKEN_SECRET = 'k'.repeat(48);
    invites = new RegistrationInvitesStoreFake();
    notify = new NotificationClientFake();
    coordStore = new UserStoreFake();
    orgStore = new OrganisationStoreFake();
    _setUserStore(coordStore);
    _setOrganisationStore(orgStore);
  });

  afterEach(() => {
    _setUserStore(null);
    _setOrganisationStore(null);
  });

  const run = (recipients: InviteRecipient[], over: Partial<MintBatchDeps> = {}) =>
    mintInviteBatch({
      invites,
      transport: new NotifyEmailTransport(notify, SEND_BUDGET_MS),
      role: 'coordinator',
      orgId: ORG_ID,
      orgName: 'Enable India',
      inviterEmail: 'owner@enable.org',
      recipients,
      ttlSec: 14 * 24 * 3600,
      createdBy: `grant:${ORG_ID}`,
      log,
      requestId: 'req-1',
      ...over,
    });

  it('mints and mails a fresh invite (sent), de-dupes within the batch', async () => {
    const s = await run([{ email: 'New@X.org', name: 'Nina' }, { email: 'new@x.org' }]);
    expect(s.sent).toBe(1);
    expect(s.resent).toBe(0);
    expect(s.invalid).toEqual([{ email: 'new@x.org', reason: 'duplicate_in_batch' }]);
    expect(notify.sent).toHaveLength(1);
  });

  it('flags an invalid address', async () => {
    const s = await run([{ email: 'not-an-email' }]);
    expect(s.invalid).toEqual([{ email: 'not-an-email', reason: 'invalid_email' }]);
    expect(notify.sent).toHaveLength(0);
  });

  it('refreshes an existing pending invite (resent)', async () => {
    invites.seed([buildRegistrationInvite({ jti: 'j1', parentOrgId: ORG_ID, email: 'a@x.org' })]);
    const s = await run([{ email: 'a@x.org' }]);
    expect(s.resent).toBe(1);
    expect(s.sent).toBe(0);
  });

  it('keeps the invite of a failed delivery and counts it as not emailed', async () => {
    notify.enqueue(refused());
    const s = await run([{ email: 'drop@x.org' }]);
    expect(s).toMatchObject({ sent: 0, resent: 0, not_emailed: 1, invalid: [] });
    expect(notify.sent).toHaveLength(1);
    const row = await invites.findPendingByOrgAndEmail(ORG_ID, 'coordinator', 'drop@x.org');
    expect(row.ok && row.value).toBeTruthy();
  });

  it('reports no invite as not emailed when every email is sent', async () => {
    const s = await run([{ email: 'a@x.org' }, { email: 'b@x.org' }]);
    expect(s).toMatchObject({ sent: 2, not_emailed: 0 });
  });

  it('still mints invites, counted as not emailed, when the notification-service settings are not set', async () => {
    const s = await run([{ email: 'a@x.org' }, { email: 'b@x.org' }], {
      transport: new NotifyEmailTransport(new DisabledNotificationClient(), 15_000),
    });
    expect(s).toMatchObject({ sent: 0, resent: 0, not_emailed: 2, invalid: [] });
    for (const email of ['a@x.org', 'b@x.org']) {
      const row = await invites.findPendingByOrgAndEmail(ORG_ID, 'coordinator', email);
      expect(row.ok && row.value).toBeTruthy();
    }
  });

  it('reports own-org coordinators under existing, mails nothing', async () => {
    coordStore.seed([
      buildCoordinator({
        id: 'c1',
        contact: { name: 'Asha', email: 'member@x.org', phone: '+919000000001' },
        parentOrgId: ORG_ID,
        status: 'active',
      }),
    ]);
    const s = await run([{ email: 'Member@x.org' }]);
    expect(s.existing).toEqual([{ email: 'Member@x.org', status: 'active' }]);
    expect(s.sent + s.resent).toBe(0);
    expect(notify.sent).toHaveLength(0);
  });

  it('mails an org invite with the org registration link', async () => {
    const s = await run([{ email: 'child@x.org' }], { role: 'org_owner' });
    expect(s.sent).toBe(1);
    expect(notify.sent[0]?.variables.inviteUrl).toMatch(/\/register\/owner\?invite=/);
    const row = await invites.findPendingByOrgAndEmail(ORG_ID, 'org_owner', 'child@x.org');
    expect(row.ok && row.value?.role).toBe('org_owner');
  });

  it('treats an own-org coordinator as another account on an org invite (sent, not existing)', async () => {
    coordStore.seed([
      buildCoordinator({
        id: 'c1',
        contact: { name: 'Asha', email: 'member@x.org', phone: '+919000000001' },
        parentOrgId: ORG_ID,
        status: 'active',
      }),
    ]);
    const s = await run([{ email: 'member@x.org' }], { role: 'org_owner' });
    expect(s.existing).toEqual([]);
    expect(s.sent).toBe(1);
  });

  it("another org's coordinator gets the you-already-have-an-account mail (sent)", async () => {
    coordStore.seed([
      buildCoordinator({
        id: 'c2',
        contact: { name: 'Bo', email: 'other@x.org', phone: '+919000000002' },
        parentOrgId: 'some-other-org',
        status: 'active',
      }),
    ]);
    const s = await run([{ email: 'other@x.org' }]);
    expect(s.sent).toBe(1);
    expect(s.existing).toHaveLength(0);
    expect(notify.sent).toHaveLength(1);
  });

  it('an existing org owner is treated as another account (sent)', async () => {
    orgStore.seed([buildOrganisation({ id: 'o1', slug: 'o1', ownerEmail: 'owner2@x.org' })]);
    const s = await run([{ email: 'owner2@x.org' }]);
    expect(s.sent).toBe(1);
    expect(notify.sent).toHaveLength(1);
  });

  it('reports the owner of an org directly under this one under existing on an org invite', async () => {
    orgStore.seed([
      buildOrganisation({
        id: 'o1',
        slug: 'o1',
        parentId: ORG_ID,
        status: 'inactive',
        ownerEmail: 'owner2@x.org',
      }),
    ]);
    const s = await run([{ email: 'owner2@x.org' }], { role: 'org_owner' });
    expect(s.sent).toBe(0);
    expect(s.existing).toEqual([{ email: 'owner2@x.org', status: 'inactive' }]);
    expect(notify.sent).toHaveLength(0);
  });

  it('the root owner is treated as another account', async () => {
    orgStore.seedRoot(
      buildOrganisation({ id: 'root', slug: 'network', ownerEmail: 'admin@x.org' }),
    );
    const s = await run([{ email: 'admin@x.org' }]);
    expect(s.sent).toBe(1);
  });

  it("another org's owner is treated as another account", async () => {
    orgStore.seed([
      buildOrganisation({
        id: 'other',
        slug: 'other-org',
        ownerEmail: 'otherowner@x.org',
        status: 'active',
      }),
    ]);
    const s = await run([{ email: 'otherowner@x.org' }]);
    expect(s.sent).toBe(1);
  });

  it('refreshes (resent) for an existing-account address with a pending invite', async () => {
    orgStore.seed([buildOrganisation({ id: 'o2', slug: 'o2', ownerEmail: 'own@x.org' })]);
    invites.seed([buildRegistrationInvite({ jti: 'j2', parentOrgId: ORG_ID, email: 'own@x.org' })]);
    const s = await run([{ email: 'own@x.org' }]);
    expect(s.resent).toBe(1);
  });

  it('counts a refreshed invite whose note failed as not emailed', async () => {
    orgStore.seed([buildOrganisation({ id: 'o2', slug: 'o2', ownerEmail: 'own@x.org' })]);
    invites.seed([buildRegistrationInvite({ jti: 'j2', parentOrgId: ORG_ID, email: 'own@x.org' })]);
    notify.enqueue(refused());
    const s = await run([{ email: 'own@x.org' }]);
    expect(s).toMatchObject({ sent: 0, resent: 0, not_emailed: 1 });
  });

  describe('store failures', () => {
    it('store_error when the coordinator lookup fails', async () => {
      coordStore.findByContactEmail = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const s = await run([{ email: 'x@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'x@x.org', reason: 'store_error' }]);
    });

    it('store_error when the org-owner lookups fail', async () => {
      orgStore.findByOwnerEmail = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const s = await run([{ email: 'x@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'x@x.org', reason: 'store_error' }]);
    });

    it('store_error when creating the invite row fails (none path)', async () => {
      invites.create = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const s = await run([{ email: 'x@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'x@x.org', reason: 'store_error' }]);
    });

    it('store_error when the refresh of an existing pending invite fails', async () => {
      invites.seed([buildRegistrationInvite({ jti: 'j3', parentOrgId: ORG_ID, email: 'r@x.org' })]);
      invites.refresh = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const s = await run([{ email: 'r@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'r@x.org', reason: 'store_error' }]);
    });

    it('store_error on the existing-account path when the invite row cannot be kept', async () => {
      orgStore.seed([buildOrganisation({ id: 'o3', slug: 'o3', ownerEmail: 'own3@x.org' })]);
      invites.create = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const s = await run([{ email: 'own3@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'own3@x.org', reason: 'store_error' }]);
    });
  });

  describe('DUPLICATE_PENDING create→find→refresh race', () => {
    it('refreshes the row the racing insert created (resent)', async () => {
      let finds = 0;
      invites.findPendingByOrgAndEmail = async () => {
        finds += 1;
        return finds === 1
          ? { ok: true, value: null }
          : { ok: true, value: buildRegistrationInvite({ jti: 'j-race' }) };
      };
      invites.create = async () => ({
        ok: false,
        error: { code: 'DUPLICATE_PENDING', message: 'race' },
      });
      invites.refresh = async (jti) => ({ ok: true, value: buildRegistrationInvite({ jti }) });
      const s = await run([{ email: 'race@x.org' }]);
      expect(s.resent).toBe(1);
    });

    it('store_error when the second lookup finds nothing after the race', async () => {
      invites.findPendingByOrgAndEmail = async () => ({ ok: true, value: null });
      invites.create = async () => ({
        ok: false,
        error: { code: 'DUPLICATE_PENDING', message: 'race' },
      });
      const s = await run([{ email: 'race2@x.org' }]);
      expect(s.invalid).toEqual([{ email: 'race2@x.org', reason: 'store_error' }]);
    });
  });
  describe('through notification-service', () => {
    const transportDown = () => err(new NotifyTransportError('network down'));

    beforeEach(() => {
      // Only Date is faked, so the send's own timers still run.
      vi.useFakeTimers({ now: new Date('2026-10-01T10:00:00Z'), toFake: ['Date'] });
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('sends a named coordinator invite with every variable in its contract format', async () => {
      const s = await run([{ email: 'New@X.org', name: 'Nina' }]);
      expect(s.sent).toBe(1);
      expect(notify.sent).toHaveLength(1);
      const event = notify.sent[0]!;
      expect(event).toMatchObject({
        event_type: 'aggregator.invite.coordinator.named',
        to: { email: 'new@x.org' },
        priority: 'normal',
        correlation_id: 'req-1',
        variables: {
          orgName: 'Enable India',
          inviterEmail: 'owner@enable.org',
          expiresOn: '15 Oct 2026',
          recipientName: 'Nina',
        },
      });
      expect(Object.keys(event.variables).sort()).toEqual(
        ['expiresOn', 'inviteUrl', 'inviterEmail', 'orgName', 'recipientName'].sort(),
      );
      expect(event.variables.inviteUrl).toMatch(
        /^http:\/\/localhost:3000\/register\/coordinator\?invite=.+/,
      );
      expect(event.idempotency_key).toMatch(
        /^aggregator:aggregator\.invite\.coordinator\.named:[0-9a-f-]{36}$/,
      );
    });

    it('sends an unnamed org invite, and an empty org name as a dash', async () => {
      await run([{ email: 'child@x.org' }], { role: 'org_owner', orgName: ' ' });
      const event = notify.sent[0]!;
      expect(event.event_type).toBe('aggregator.invite.org');
      expect(event.variables).not.toHaveProperty('recipientName');
      expect(event.variables.orgName).toBe('—');
      expect(event.variables.inviteUrl).toMatch(/\/register\/owner\?invite=/);
    });

    it('sends the existing-account note to an address that already has an account', async () => {
      orgStore.seed([buildOrganisation({ id: 'o1', slug: 'o1', ownerEmail: 'owner2@x.org' })]);
      await run([{ email: 'owner2@x.org' }]);
      expect(notify.sent).toEqual([
        expect.objectContaining({
          event_type: 'aggregator.invite.existing_account',
          to: { email: 'owner2@x.org' },
          variables: { orgName: 'Enable India', signInUrl: 'http://localhost:3000/login' },
        }),
      ]);
    });

    it('stops sending the rest of the batch after an email gets no answer, and counts the rest as not emailed', async () => {
      notify.enqueue(transportDown(), transportDown());
      const s = await run([{ email: 'a@x.org' }, { email: 'b@x.org' }, { email: 'c@x.org' }]);
      // The first email may have reached notification-service, so it counts as sent.
      expect(s).toMatchObject({ sent: 1, resent: 0, not_emailed: 2, invalid: [] });
      // The first address was tried twice (one retry); the others not at all.
      expect(notify.sent.map((e) => e.to.email)).toEqual(['a@x.org', 'a@x.org']);
      // Every invite is still minted, so a resend refreshes it.
      for (const email of ['a@x.org', 'b@x.org', 'c@x.org']) {
        const row = await invites.findPendingByOrgAndEmail(ORG_ID, 'coordinator', email);
        expect(row.ok && row.value).toBeTruthy();
      }
    });

    it('counts a refreshed invite skipped after no answer as not emailed', async () => {
      invites.seed([buildRegistrationInvite({ jti: 'j1', parentOrgId: ORG_ID, email: 'b@x.org' })]);
      notify.enqueue(transportDown(), transportDown());
      const s = await run([{ email: 'a@x.org' }, { email: 'b@x.org' }]);
      expect(s).toMatchObject({ sent: 1, resent: 0, not_emailed: 1 });
    });

    it('counts a refreshed invite whose email got no answer as resent', async () => {
      invites.seed([buildRegistrationInvite({ jti: 'j1', parentOrgId: ORG_ID, email: 'a@x.org' })]);
      notify.enqueue(transportDown(), transportDown());
      const s = await run([{ email: 'a@x.org' }]);
      expect(s).toMatchObject({ sent: 0, resent: 1, not_emailed: 0 });
    });

    it('keeps sending the batch after a refusal', async () => {
      notify.enqueue(ok({ ok: false, status: 400, error: 'invalid_request', kind: 'caller' }));
      const s = await run([{ email: 'a@x.org' }, { email: 'b@x.org' }]);
      expect(s).toMatchObject({ sent: 1, not_emailed: 1 });
      expect(notify.sent.map((e) => e.to.email)).toEqual(['a@x.org', 'b@x.org']);
    });
  });
});
