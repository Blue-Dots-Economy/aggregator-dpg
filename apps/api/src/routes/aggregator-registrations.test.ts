import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../services/user-store/index.js';
import { IdpAdminFake, _setIdpAdmin } from '../services/idp-admin/index.js';
import {
  OrganisationStoreFake,
  _setOrganisationStore,
  buildOrganisation,
} from '../services/organisation-store/index.js';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import { NotifyEmailTransport, _setEmailTransport } from '../services/notify/transport.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import { ConsentLedgerFake } from '@aggregator-dpg/consent-ledger/testing';
import { _setConsentLedger } from '../services/consent-ledger/index.js';
import { _setSubmitRateChecker } from '../services/submit-rate.js';
import { _setNetworkConfig } from '../services/network-config.js';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type * as ConfigLoaderFs from '@aggregator-dpg/config-loader/fs';
import { NO_CONSENT_WRITE } from '../services/consent-ledger/hook.js';
import { randomUUID } from 'node:crypto';
import {
  RegistrationInvitesStoreFake,
  buildRegistrationInvite,
  _setRegistrationInvitesStore,
} from '../services/registration-invites-store/index.js';
import { mintInviteToken, _resetInviteTokenKey } from '../services/invite-token.js';

const { loadConsentConfigMock } = vi.hoisted(() => ({ loadConsentConfigMock: vi.fn() }));
vi.mock('@aggregator-dpg/config-loader/fs', async (importOriginal) => {
  const actual = await importOriginal<typeof ConfigLoaderFs>();
  return { ...actual, loadConsentConfig: loadConsentConfigMock };
});

const SERVICE_BEARER = 'service-token';
const INVITING_ORG = '00000000-0000-4000-8000-0000000000c1';
const AUTH_HEADER = { authorization: `Bearer ${SERVICE_BEARER}` };

describe('POST /v1/user/invite/accept', () => {
  let app: FastifyInstance;
  let userStore: UserStoreFake;
  let idp: IdpAdminFake;
  let notify: NotificationClientFake;
  let invites: RegistrationInvitesStoreFake;

  /** Accepts a coordinator invite for the body's email into the inviting org. */
  async function acceptInvite(payload: Record<string, unknown>) {
    const contact = payload['contact'];
    const email =
      typeof contact === 'object' &&
      contact !== null &&
      'email' in contact &&
      typeof contact.email === 'string'
        ? contact.email.toLowerCase()
        : 'nobody@example.org';
    const jti = randomUUID();
    invites.seed([
      buildRegistrationInvite({
        jti,
        parentOrgId: INVITING_ORG,
        email,
        status: 'pending',
        expiresAt: new Date(Date.now() + 86_400_000),
      }),
    ]);
    const { token } = await mintInviteToken({ jti, org: INVITING_ORG, email });
    return app.inject({
      method: 'POST',
      url: '/v1/user/invite/accept',
      headers: AUTH_HEADER,
      payload: { ...payload, invite: token },
    });
  }
  let consentLedger: ConsentLedgerFake;

  beforeEach(async () => {
    _resetInviteTokenKey();
    _resetJwks();
    process.env.APPROVAL_TOKEN_SECRET = 'k'.repeat(48);
    process.env.ADMIN_EMAILS = 'reviewer@bluedots.local';
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'bluedots';

    userStore = new UserStoreFake();
    idp = new IdpAdminFake();
    notify = new NotificationClientFake();
    consentLedger = new ConsentLedgerFake();

    loadConsentConfigMock.mockReset();
    const actualLoader = await vi.importActual<typeof ConfigLoaderFs>(
      '@aggregator-dpg/config-loader/fs',
    );
    loadConsentConfigMock.mockImplementation(actualLoader.loadConsentConfig);

    // Pin the limiter to always-allow: these cases are not about throttling,
    // and the default checker talks to a real Redis, where every file shares
    // the one `(ip, email)` bucket and exhausts it mid-run. Cases that DO
    // assert a 429 override this per test.
    _setSubmitRateChecker(async () => ({ allowed: true, retryAfterSeconds: 0 }));
    _setNetworkConfig(buildBlueDotConfig());

    _setUserStore(userStore);
    const orgStore = new OrganisationStoreFake();
    orgStore.seed([
      buildOrganisation({
        id: INVITING_ORG,
        slug: 'inviting',
        status: 'active',
        ownerEmail: 'owner@o.org',
      }),
    ]);
    _setOrganisationStore(orgStore);
    invites = new RegistrationInvitesStoreFake();
    _setRegistrationInvitesStore(invites);
    _setIdpAdmin(idp);
    _setEmailTransport(new NotifyEmailTransport(notify, 15_000));
    _setConsentLedger(consentLedger);
    _setAccessTokenVerifier(async (token) => {
      if (token === SERVICE_BEARER) {
        return { sub: 'service-account-aggregator-bff', azp: 'aggregator-bff' };
      }
      throw new Error('invalid token');
    });

    app = await buildApp();
  });

  afterAll(async () => {
    await app?.close();
    _setSubmitRateChecker(null);
    _setNetworkConfig(null);
    _setUserStore(null);
    _setOrganisationStore(null);
    _setIdpAdmin(null);
    _setEmailTransport(null);
    _setConsentLedger(null);
    _setAccessTokenVerifier(null);
  });

  const validBody = {
    name: 'TRRAIN',
    type: 'seeker',
    contact: {
      name: 'Asha Kumari',
      phone: '+919876543210',
      email: 'asha@trrain.org',
    },
    consent: {
      value: true,
      given_at: '2026-01-15T10:00:00Z',
      valid_till: '2099-01-15T10:00:00Z',
    },
  };

  it('creates a pending coordinator with an enabled, unverified, invited Keycloak user on valid payload', async () => {
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(201);
    const body = res.json() as {
      user_id: string;
      org_slug: string;
      message: string;
    };
    expect(body.user_id).toMatch(/^[0-9a-f-]{36}$/);
    expect(body.org_slug).toMatch(/^trrain-[0-9a-f]{4}$/);
    expect(body.message).toContain('Registration received');

    const stored = await userStore.findById(body.user_id);
    if (stored.ok) expect(stored.value?.orgSlug).toBe(body.org_slug);

    const kcUser = await idp.findByEmail(validBody.contact.email);
    expect(kcUser.ok && kcUser.value).toBeTruthy();
    if (kcUser.ok && kcUser.value) {
      expect(kcUser.value.enabled).toBe(true);
      expect(kcUser.value.emailVerified).toBe(false);
      expect(kcUser.value.attributes?.aggregator_id).toBeUndefined();
      expect(kcUser.value.attributes?.user_id?.[0]).toBe(body.user_id);
      expect(kcUser.value.attributes?.aggregator_type?.[0]).toBe(validBody.type);
      expect(kcUser.value.attributes?.phoneNumber?.[0]).toBe(validBody.contact.phone);
      expect(kcUser.value.attributes?.decision_made?.[0]).toBe('invited');
      // Removed attributes per the new flow:
      expect(kcUser.value.attributes?.org_slug).toBeUndefined();
      expect(kcUser.value.attributes?.association).toBeUndefined();
    }

    expect(notify.sent).toHaveLength(0);

    // Consent ledger should have one row for the aggregator
    const ledgerRows = consentLedger.list();
    expect(ledgerRows).toHaveLength(1);
    const consentRow = ledgerRows[0];
    expect(consentRow?.subjectType).toBe('user');
    expect(consentRow?.subjectId).toBe(body.user_id);
    expect(consentRow?.termsVersion).toBeGreaterThanOrEqual(1);
    expect(consentRow?.privacyVersion).toBeGreaterThanOrEqual(1);
    expect(consentRow?.source).toBe('registration');
    // network/brand must come from AGGREGATOR_NETWORK/AGGREGATOR_BRAND (not a
    // different config var) so the recorded version matches what the web layer displayed.
    expect(consentRow?.network).toBe('blue_dot'); // default when AGGREGATOR_NETWORK unset
    expect(consentRow?.brand).toBeNull(); // default when AGGREGATOR_BRAND unset
  });

  it.each([['+91 98765 43210'], ['987-654-3210'], ['(987) 654 3210'], ['098765 43210']])(
    'stores a phone typed as %j as +919876543210',
    async (typed) => {
      const res = await acceptInvite({
        ...validBody,
        contact: { ...validBody.contact, phone: typed },
      });
      expect(res.statusCode).toBe(201);
      const { user_id } = res.json() as { user_id: string };
      const stored = await userStore.findById(user_id);
      expect(stored.ok && stored.value?.contactPhone).toBe('+919876543210');
      const kcUser = await idp.findByEmail(validBody.contact.email);
      expect(kcUser.ok && kcUser.value?.attributes?.phoneNumber?.[0]).toBe('+919876543210');
    },
  );

  it('400 INVALID_PHONE with the reason for a number outside the deployment countries', async () => {
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, phone: '+44 7911 123456' },
    });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: { code: string; detail: string } };
    expect(body.error.code).toBe('INVALID_PHONE');
    expect(body.error.detail).toBe('phone numbers starting +44 are not accepted');
  });

  it('rejects a type that is not one of the network domains (400)', async () => {
    const res = await acceptInvite({ ...validBody, type: 'both' });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: { code: string; fields?: Record<string, unknown> } };
    expect(body.error.code).toBe('SCHEMA_VALIDATION');
    expect(body.error.fields).toMatchObject({ type: 'invalid' });
    // Nothing was created.
    const all = await userStore.list({ status: 'pending', limit: 10, offset: 0 });
    expect(all.ok && all.value.rows.length).toBe(0);
  });

  it('records aggregator consent in the ledger on successful registration', async () => {
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(201);
    const { user_id } = res.json() as { user_id: string };

    const ledgerRows = consentLedger.list();
    expect(ledgerRows).toHaveLength(1);
    expect(ledgerRows[0]?.subjectType).toBe('user');
    expect(ledgerRows[0]?.subjectId).toBe(user_id);
  });

  it('records the resolved AGGREGATOR_NETWORK and AGGREGATOR_BRAND in the consent ledger', async () => {
    process.env.AGGREGATOR_NETWORK = 'orange_dot';
    process.env.AGGREGATOR_BRAND = 'onetac';
    try {
      const res = await acceptInvite({
        ...validBody,
        contact: { ...validBody.contact, email: 'brand@test.org', phone: '+919999999999' },
      });
      expect(res.statusCode).toBe(201);
      const ledgerRows = consentLedger.list();
      expect(ledgerRows).toHaveLength(1);
      expect(ledgerRows[0]?.network).toBe('orange_dot');
      expect(ledgerRows[0]?.brand).toBe('onetac');
    } finally {
      delete process.env.AGGREGATOR_NETWORK;
      delete process.env.AGGREGATOR_BRAND;
    }
  });

  it('fails registration (fail-closed) when the consent ledger write fails', async () => {
    // Make the ledger always return an error
    consentLedger.recordRegistrationConsent = async () => ({
      success: false as const,
      error: Object.assign(new Error('ledger down'), {
        name: 'UpstreamError',
        code: 'CONSENT_INSERT_FAILED',
      }) as BaseError,
    });

    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'ledger-fail@trrain.org' },
    });
    // Fail-closed: no consent recorded → the registration is rolled back, not 201.
    expect(res.statusCode).toBe(500);
    const body = res.json() as { error: { code: string } };
    expect(body.error.code).toBe('CONSENT_WRITE_FAILED');
    // One transaction (0029): the row never existed, so nothing is left behind.
    const found = await userStore.findByContactEmail('ledger-fail@trrain.org');
    expect(found.ok && found.value).toBeNull();
  });

  it('returns 401 when Bearer is missing', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/user/invite/accept',
      payload: { ...validBody, invite: 'tok' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('returns 401 when Bearer is invalid', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/v1/user/invite/accept',
      headers: { authorization: 'Bearer junk' },
      payload: { ...validBody, invite: 'tok' },
    });
    expect(res.statusCode).toBe(401);
  });

  it('rejects payload missing required fields', async () => {
    const res = await acceptInvite({ name: 'X' });
    expect(res.statusCode).toBe(400);
    const body = res.json() as { error: { code: string; title: string; requestId: string } };
    expect(body.error.code).toBe('SCHEMA_VALIDATION');
    expect(body.error.title).toBeTruthy();
    expect(body.error.requestId).toMatch(/^req-/);
  });

  it('rejects malformed email', async () => {
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'not-an-email' },
    });
    expect(res.statusCode).toBe(400);
  });

  it('returns 409 when the email already exists in Keycloak', async () => {
    await idp.createUser({ email: validBody.contact.email });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: { code: string; title: string; detail: string } };
    expect(body.error.code).toBe('USER_EXISTS');
    expect(body.error.title).toBe('Email already in use');
    expect(body.error.detail).toContain('already registered');
  });

  it('returns 409 when the phone is already used by another user', async () => {
    await idp.createUser({
      email: 'someone-else@trrain.org',
      phone: '+919876543210',
      attributes: { user_id: 'other-agg' },
    });
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'asha2@trrain.org' },
    });
    expect(res.statusCode).toBe(409);
    const body = res.json() as { error: { code: string; title: string; requestId: string } };
    expect(body.error.code).toBe('PHONE_EXISTS');
    expect(body.error.title).toBe('Phone already in use');
    expect(body.error.requestId).toMatch(/^req-/);
  });

  it('rolls back the aggregator row when KC createUser fails', async () => {
    // Monkey-patch createUser to fail while leaving findByEmail untouched.
    const originalCreate = idp.createUser.bind(idp);
    idp.createUser = async () => ({
      ok: false as const,
      error: { code: 'IDP_UNAVAILABLE' as const, message: 'kc down' },
    });

    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'asha2@trrain.org' },
    });
    expect(res.statusCode).toBe(503);

    // No aggregator row should remain — the route rolls it back when KC
    // creation fails.
    const allByPrefix = await Promise.all(
      ['trrain-0001', 'trrain-0002', 'trrain-0003'].map((s) => userStore.findBySlug(s)),
    );
    for (const r of allByPrefix) if (r.ok) expect(r.value).toBeNull();

    idp.createUser = originalCreate;
  });

  it('400 NAME_INVALID_CHARACTERS, row rolled back, when the IdP refuses the name', async () => {
    const originalCreate = idp.createUser.bind(idp);
    idp.createUser = async () => ({
      ok: false as const,
      error: { code: 'INVALID_NAME' as const, message: 'name has a refused character' },
    });
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, name: 'Asha (Field)', email: 'asha3@trrain.org' },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('NAME_INVALID_CHARACTERS');
    idp.createUser = originalCreate;
  });

  async function seedPending(overrides?: {
    status?: 'pending' | 'inactive' | 'active';
    rejectedAt?: Date;
  }) {
    const created = await userStore.create({
      recordConsent: NO_CONSENT_WRITE,
      orgSlug: 'trrain-aaaa',
      name: 'TRRAIN',
      type: 'seeker',
      orgId: '00000000-0000-0000-0000-0000000000d0',
      contact: {
        name: 'Asha Kumari',
        phone: '+919876543210',
        email: 'asha@trrain.org',
      },
      consent: validBody.consent,
      createdBy: 'self',
      updatedBy: 'self',
    });
    if (!created.ok) throw new Error('seed failed');
    const id = created.value.id;
    if (overrides?.status === 'inactive') {
      // Mirror the reject path: stamp write-once rejected_at (#726).
      await userStore.update(id, {
        status: 'inactive',
        rejectedAt: overrides.rejectedAt ?? new Date(),
        updatedBy: 'admin',
      });
    } else if (overrides?.status && overrides.status !== 'pending') {
      await userStore.updateStatus(id, overrides.status, 'admin');
    }
    await idp.createUser({
      email: 'asha@trrain.org',
      phone: '+919876543210',
      enabled: false,
      attributes: {
        user_id: id,
        aggregator_type: 'seeker',
        phoneNumber: '+919876543210',
        decision_made: overrides?.status === 'inactive' ? 'rejected' : 'pending',
      },
    });
    return id;
  }

  it('still returns 409 when the email belongs to an active aggregator', async () => {
    await seedPending({ status: 'active' });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('USER_EXISTS');
  });

  it('400 SCHEMA_VALIDATION when `type` is not a domain declared by the active network (Ajv)', async () => {
    const res = await acceptInvite({ ...validBody, type: 'not-a-real-domain' });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('SCHEMA_VALIDATION');
  });

  it('503 DB_UNAVAILABLE when findByContactEmail fails', async () => {
    userStore.findByContactEmail = async () => ({
      ok: false,
      error: { code: 'DB_UNAVAILABLE', message: 'db down' },
    });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(503);
    expect((res.json() as { error: { code: string } }).error.code).toBe('DB_UNAVAILABLE');
  });

  it('503 DB_UNAVAILABLE when findByContactPhone fails', async () => {
    userStore.findByContactPhone = async () => ({
      ok: false,
      error: { code: 'DB_UNAVAILABLE', message: 'db down' },
    });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(503);
    expect((res.json() as { error: { code: string } }).error.code).toBe('DB_UNAVAILABLE');
  });

  it('409 PHONE_EXISTS when the phone already exists in the DB (no matching KC user)', async () => {
    // A prior aggregator row already holds this phone (e.g. KC user was
    // separately cleaned up but the DB row remains) — the DB-level phone
    // uniqueness check must still catch it before any KC calls happen.
    userStore.seed([
      buildCoordinator({
        id: '33333333-3333-3333-3333-333333333333',
        orgSlug: 'other-org',
        contact: { name: 'Other', phone: '+919876543210', email: 'other@other.org' },
        status: 'pending',
      }),
    ]);
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('PHONE_EXISTS');
  });

  it('503 IDP_UNAVAILABLE when idp.findByEmail fails', async () => {
    idp.findByEmail = async () => ({
      ok: false,
      error: { code: 'IDP_UNAVAILABLE', message: 'kc down' },
    });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(503);
    expect((res.json() as { error: { code: string } }).error.code).toBe('IDP_UNAVAILABLE');
  });

  it('503 IDP_UNAVAILABLE when idp.findByAttribute(phoneNumber) fails', async () => {
    idp.findByAttribute = async () => ({
      ok: false,
      error: { code: 'IDP_UNAVAILABLE', message: 'kc down' },
    });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(503);
    expect((res.json() as { error: { code: string } }).error.code).toBe('IDP_UNAVAILABLE');
  });

  it.each([
    ['DUPLICATE_SLUG', 503, 'DUPLICATE_SLUG'],
    ['DUPLICATE_PHONE', 409, 'PHONE_EXISTS'],
    ['DUPLICATE_EMAIL', 409, 'USER_EXISTS'],
    ['CHECK_VIOLATION', 400, 'SCHEMA_VALIDATION'],
    ['DB_UNAVAILABLE', 503, 'DB_UNAVAILABLE'],
    ['NOT_FOUND', 503, 'DB_UNAVAILABLE'],
  ] as const)('maps userStore.create error %s to %d %s', async (storeCode, status, errCode) => {
    userStore.create = async () => ({
      ok: false,
      error: { code: storeCode, message: 'store error' },
    });
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(status);
    expect((res.json() as { error: { code: string } }).error.code).toBe(errCode);
  });

  it('500 CONSENT_WRITE_FAILED (rolled back) when the consent config fails to load', async () => {
    loadConsentConfigMock.mockRejectedValueOnce(new Error('disk error'));
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'consent-fail@trrain.org' },
    });
    expect(res.statusCode).toBe(500);
    expect((res.json() as { error: { code: string } }).error.code).toBe('CONSENT_WRITE_FAILED');
    const found = await userStore.findByContactEmail('consent-fail@trrain.org');
    expect(found.ok && found.value).toBeNull();
  });

  it('409 USER_EXISTS (rolled back) when idp.createUser races to USER_EXISTS after the pre-check passed', async () => {
    idp.createUser = async () => ({
      ok: false,
      error: { code: 'USER_EXISTS', message: 'race: user created concurrently' },
    });
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'race@trrain.org' },
    });
    expect(res.statusCode).toBe(409);
    expect((res.json() as { error: { code: string } }).error.code).toBe('USER_EXISTS');
    const found = await userStore.findByContactEmail('race@trrain.org');
    expect(found.ok && found.value).toBeNull();
  });

  it('clamps a consent valid_till far beyond the max validity window to the server ceiling', async () => {
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'long-consent@trrain.org' },
      consent: {
        value: true,
        given_at: '2026-01-15T10:00:00Z',
        valid_till: '2099-01-15T10:00:00Z',
      },
    });
    expect(res.statusCode).toBe(201);
    const { user_id } = res.json() as { user_id: string };
    const stored = await userStore.findById(user_id);
    if (stored.ok && stored.value) {
      const validTill = new Date(stored.value.consent?.valid_till ?? 0).getTime();
      const now = Date.now();
      const fiveYearsMs = 5 * 365 * 24 * 60 * 60 * 1000;
      // Clamped well under the requested 2099 date, at ~5 years from now.
      expect(validTill).toBeLessThan(now + fiveYearsMs + 60_000);
      expect(validTill).toBeGreaterThan(now + fiveYearsMs - 60_000);
    }
    // What the ledger row itself stores (0029: the only home of consent).
    const row = consentLedger.list().find((r) => r.subjectId === user_id);
    const ledgerTill = row?.validTill?.getTime() ?? 0;
    const fiveYears = 5 * 365 * 24 * 60 * 60 * 1000;
    expect(ledgerTill).toBeGreaterThan(Date.now() + fiveYears - 60_000);
    expect(ledgerTill).toBeLessThan(Date.now() + fiveYears + 60_000);
  });

  it('400 SCHEMA_VALIDATION for a consent that is already expired; nothing is created', async () => {
    const before = consentLedger.list().length;
    const res = await acceptInvite({
      ...validBody,
      contact: { ...validBody.contact, email: 'expired-consent@trrain.org' },
      consent: {
        value: true,
        given_at: '2020-01-15T10:00:00Z',
        valid_till: '2020-02-15T10:00:00Z',
      },
    });
    expect(res.statusCode).toBe(400);
    expect((res.json() as { error: { code: string } }).error.code).toBe('SCHEMA_VALIDATION');
    const found = await userStore.findByContactEmail('expired-consent@trrain.org');
    expect(found.ok && found.value).toBeNull();
    expect(consentLedger.list()).toHaveLength(before);
  });
  it('throttles a submit when the rate checker denies, with the org hierarchy off (429)', async () => {
    // The limiter used to sit inside the `orgHierarchyEnabled()` branch, so a
    // flat-mode deployment — the shape this whole file exercises — accepted
    // unlimited submissions on a route that provisions a KC user and sends mail.
    _setSubmitRateChecker(async () => ({ allowed: false, retryAfterSeconds: 42 }));
    const res = await acceptInvite(validBody);
    expect(res.statusCode).toBe(429);
    expect((res.json() as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
    expect(res.headers['retry-after']).toBe('42');
  });

  it('creates nothing when the submit limiter denies', async () => {
    _setSubmitRateChecker(async () => ({ allowed: false, retryAfterSeconds: 1 }));
    await acceptInvite(validBody);
    // Throttled before any provisioning — no KC user and no mail.
    const kcUser = await idp.findByEmail(validBody.contact.email);
    expect(kcUser.ok && kcUser.value).toBeNull();
    expect(notify.sent.length).toBe(0);
  });
});
