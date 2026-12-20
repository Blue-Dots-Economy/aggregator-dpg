import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import { _setSignalStackWriter } from '../services/signalstack.js';
import { _setNetworkConfig } from '../services/network-config.js';
import { _setCredentialService } from '../services/credential-service.js';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../services/user-store/index.js';
import { IdpAdminFake, _setIdpAdmin } from '../services/idp-admin/index.js';
import {
  OrganisationStoreFake,
  buildOrganisation,
  _setOrganisationStore,
} from '../services/organisation-store/index.js';
import {
  SignalStackWriterFake,
  buildProfileVerification,
} from '@aggregator-dpg/signalstack-writer/testing';
import type { SignalStackProfileVerification } from '@aggregator-dpg/signalstack-writer/interface';
import { CredentialServiceFake } from '@aggregator-dpg/profile-verification/testing';
import { reviewVersion } from '@aggregator-dpg/profile-verification/verify';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { err } from '@aggregator-dpg/shared-primitives/result';

const AGG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const ORG = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
const SS_ORG = 'org_aaa_signalstack';
const ITEM = 'item-555';
const AUTH = { authorization: 'Bearer agg-a' };

describe('participant verification routes', () => {
  let app: FastifyInstance;
  let writer: SignalStackWriterFake;
  let credentials: CredentialServiceFake;
  let userStore: UserStoreFake;
  let orgs: OrganisationStoreFake;

  const seedProfile = (verification: SignalStackProfileVerification, actingOrgId = SS_ORG) =>
    writer.seed({
      profiles: [
        {
          item_id: ITEM,
          item_network: 'blue_dot',
          item_domain: 'seeker',
          item_type: 'profile',
          item_state: { name: 'Asha', phone: '+919999999999' },
          created_by: 'user-1',
          acting_org_id: actingOrgId,
        },
      ],
      verifications: [{ item_id: ITEM, verification }],
    });

  const verify = (review_version: string) =>
    app.inject({
      method: 'POST',
      url: `/v1/participants/${ITEM}/verify`,
      headers: AUTH,
      payload: { review_version },
    });

  const screen = () =>
    app.inject({
      method: 'GET',
      url: `/v1/participants/${ITEM}/verification`,
      headers: AUTH,
    });

  const seedCoordinator = (over: Partial<Parameters<typeof buildCoordinator>[0]>) =>
    userStore.seed([
      buildCoordinator({
        id: AGG_A,
        orgSlug: 'agg-a',
        status: 'active',
        signalstackOrgId: SS_ORG,
        parentOrgId: ORG,
        ...over,
      }),
    ]);

  const errorOf = (res: { json: () => unknown }) =>
    (res.json() as { error: { code: string; fields?: Record<string, unknown> } }).error;

  beforeEach(async () => {
    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'bluedots';
    _setNetworkConfig(buildBlueDotConfig());

    const idp = new IdpAdminFake();
    await idp.createUser({
      email: 'kc-1@x.com',
      enabled: true,
      attributes: { user_id: AGG_A, decision_made: 'approved' },
    });
    _setIdpAdmin(idp);

    userStore = new UserStoreFake();
    userStore.seed([
      buildCoordinator({
        id: AGG_A,
        orgSlug: 'agg-a',
        name: 'Asha Coordinator',
        status: 'active',
        signalstackOrgId: SS_ORG,
        parentOrgId: ORG,
      }),
    ]);
    _setUserStore(userStore);

    orgs = new OrganisationStoreFake();
    orgs.seed([
      buildOrganisation({ id: ORG, slug: 'helping-hands', displayName: 'Helping Hands' }),
    ]);
    _setOrganisationStore(orgs);

    writer = new SignalStackWriterFake();
    _setSignalStackWriter(writer);
    credentials = new CredentialServiceFake();
    credentials.seed([ORG]);
    _setCredentialService(credentials);

    _setAccessTokenVerifier(async (token) => {
      if (token !== 'agg-a') throw new Error('invalid token');
      return {
        sub: 'kc-1',
        email: 'a@x.com',
        user_id: AGG_A,
        decision_made: 'approved',
        aggregator_type: ['seeker', 'provider'],
        signalstack_org_id: SS_ORG,
      };
    });
    app = await buildApp();
  });

  afterEach(async () => {
    await app?.close();
    _setSignalStackWriter(null);
    _setCredentialService(undefined);
    _setUserStore(null);
    _setOrganisationStore(null);
    _setIdpAdmin(null);
    _setAccessTokenVerifier(null);
    _setNetworkConfig(null);
  });

  describe('GET /v1/participants/:itemId/verification', () => {
    it('401 without a token', async () => {
      const res = await app.inject({ method: 'GET', url: `/v1/participants/${ITEM}/verification` });
      expect(res.statusCode).toBe(401);
    });

    it('returns the screen data and a review_version, never to_sign', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      const res = await app.inject({
        method: 'GET',
        url: `/v1/participants/${ITEM}/verification`,
        headers: AUTH,
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as Record<string, unknown>;
      expect(body).toMatchObject({
        item_id: ITEM,
        values: { name: 'Asha', phone: '+919999999999' },
        status: 'pending',
        required: ['name', 'phone'],
        missing_required: [],
        verified_by_name: null,
        review_version: reviewVersion(ITEM, state),
      });
      expect(body).not.toHaveProperty('to_sign');
      expect(res.headers.etag).toBe(`"${reviewVersion(ITEM, state)}"`);
    });

    it('returns only the required and optional verification fields', async () => {
      writer.seed({
        profiles: [
          {
            item_id: ITEM,
            item_network: 'blue_dot',
            item_domain: 'seeker',
            item_type: 'profile',
            item_state: {
              name: 'Asha',
              phone: '+919999999999',
              email: 'asha@example.com',
              address: '12 Main Road',
            },
            created_by: 'user-1',
            acting_org_id: SS_ORG,
          },
        ],
        verifications: [{ item_id: ITEM, verification: buildProfileVerification() }],
      });
      const res = await screen();
      expect(res.statusCode).toBe(200);
      expect((res.json() as { values: unknown }).values).toEqual({
        name: 'Asha',
        phone: '+919999999999',
        email: 'asha@example.com',
      });
    });

    it('names the coordinator who verified', async () => {
      seedProfile(
        buildProfileVerification({
          status: 'verified',
          verified_by: SS_ORG,
          verified_at: '2026-12-04T10:00:00Z',
        }),
      );
      const res = await app.inject({
        method: 'GET',
        url: `/v1/participants/${ITEM}/verification`,
        headers: AUTH,
      });
      expect(res.json()).toMatchObject({
        verified_by: SS_ORG,
        verified_by_name: 'Asha Coordinator',
      });
    });

    it('has no review_version when a required field is empty', async () => {
      seedProfile(buildProfileVerification({ missing_required: ['phone'], to_sign: null }));
      const res = await app.inject({
        method: 'GET',
        url: `/v1/participants/${ITEM}/verification`,
        headers: AUTH,
      });
      expect(res.json()).toMatchObject({ missing_required: ['phone'], review_version: null });
    });

    it("404 for another coordinator's profile", async () => {
      seedProfile(buildProfileVerification(), 'someone-else');
      const res = await app.inject({
        method: 'GET',
        url: `/v1/participants/${ITEM}/verification`,
        headers: AUTH,
      });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('POST /v1/participants/:itemId/verify', () => {
    it('signs with the coordinator organisation and records it', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ status: 'verified' });
      expect(credentials.signed).toHaveLength(1);
      expect(credentials.signed[0]?.record).toMatchObject({
        organisationId: ORG,
        issuer: { name: 'Helping Hands' },
        profileRef: ITEM,
      });
    });

    it('409 DETAILS_CHANGED when the profile changed after the screen opened', async () => {
      seedProfile(buildProfileVerification());
      const res = await verify('stale-version');
      expect(res.statusCode).toBe(409);
      expect(errorOf(res)).toMatchObject({
        code: 'DETAILS_CHANGED',
        fields: { changed_fields: [] },
      });
      expect(credentials.signed).toHaveLength(0);
    });

    it('422 MISSING_REQUIRED with the empty fields', async () => {
      seedProfile(buildProfileVerification({ missing_required: ['phone'], to_sign: null }));
      const res = await verify('any');
      expect(res.statusCode).toBe(422);
      expect(errorOf(res)).toMatchObject({
        code: 'MISSING_REQUIRED',
        fields: { missing_required: ['phone'] },
      });
    });

    it('409 NOTHING_TO_CHECK for a verified profile with nothing new', async () => {
      seedProfile(buildProfileVerification({ status: 'verified' }));
      const res = await verify('any');
      expect(res.statusCode).toBe(409);
      expect(errorOf(res).code).toBe('NOTHING_TO_CHECK');
    });

    it('409 NOT_VERIFIABLE when verification is off for the profile', async () => {
      seedProfile(buildProfileVerification({ status: 'not_applicable', to_sign: null }));
      const res = await verify('any');
      expect(res.statusCode).toBe(409);
      expect(errorOf(res).code).toBe('NOT_VERIFIABLE');
    });

    it('503 VERIFICATION_UNAVAILABLE when no credential service is configured', async () => {
      _setCredentialService(null);
      const res = await verify('any');
      expect(res.statusCode).toBe(503);
      expect(errorOf(res)).toMatchObject({
        code: 'VERIFICATION_UNAVAILABLE',
        fields: { reason: 'credential_service_not_configured' },
      });
    });

    it('503 ISSUER_NOT_REGISTERED when the organisation has no DID', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      _setCredentialService(new CredentialServiceFake());
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(503);
      expect(errorOf(res).code).toBe('ISSUER_NOT_REGISTERED');
    });

    it('503 VERIFICATION_UNAVAILABLE when signing keeps failing', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      const down = () => new UpstreamError('down', { code: 'CREDENTIAL_SERVICE_UNAVAILABLE' });
      credentials.failNextSign(down());
      credentials.failNextSign(down());
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(503);
      expect(errorOf(res)).toMatchObject({
        code: 'VERIFICATION_UNAVAILABLE',
        fields: { reason: 'signing_failed' },
      });
    });

    it('403 FORBIDDEN when Signals refuses the acting organisation type', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      writer.failNextAttach(
        new UpstreamError('403', {
          code: 'SIGNALSTACK_FORBIDDEN',
          details: { upstreamCode: 'ACTING_ORG_TYPE_NOT_ALLOWED' },
        }),
      );
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(403);
      expect(errorOf(res).code).toBe('FORBIDDEN');
    });

    it('503 with a non-retryable reason when Signals rejects the signature', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      writer.failNextAttach(
        new UpstreamError('422', {
          code: 'SIGNALSTACK_UNPROCESSABLE',
          details: { upstreamCode: 'INVALID_SIGNATURE' },
        }),
      );
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(503);
      expect(errorOf(res)).toMatchObject({
        code: 'VERIFICATION_UNAVAILABLE',
        fields: { reason: 'attach_rejected' },
      });
    });

    it('retries an attach that hit a Signals 500 and verifies', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      writer.failNextAttach(
        new UpstreamError('500', {
          code: 'SIGNALSTACK_SERVER_ERROR',
          details: { status: 500, upstreamCode: 'Internal Server Error' },
        }),
      );
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(200);
    });

    it('signs after one quick retry', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      credentials.failNextSign(new UpstreamError('down', { code: 'SIGNING_FAILED' }));
      const res = await verify(reviewVersion(ITEM, state));
      expect(res.statusCode).toBe(200);
    });

    it('428 PRECONDITION_REQUIRED with neither If-Match nor review_version', async () => {
      const res = await app.inject({
        method: 'POST',
        url: `/v1/participants/${ITEM}/verify`,
        headers: AUTH,
        payload: {},
      });
      expect(res.statusCode).toBe(428);
      expect(errorOf(res)).toMatchObject({ code: 'PRECONDITION_REQUIRED' });
    });

    it('verifies with the ETag sent back as If-Match', async () => {
      const state = buildProfileVerification();
      seedProfile(state);
      const res = await app.inject({
        method: 'POST',
        url: `/v1/participants/${ITEM}/verify`,
        headers: { ...AUTH, 'if-match': `"${reviewVersion(ITEM, state)}"` },
        payload: {},
      });
      expect(res.statusCode).toBe(200);
      expect(credentials.signed).toHaveLength(1);
    });

    it('412 PRECONDITION_FAILED when If-Match no longer matches', async () => {
      seedProfile(buildProfileVerification());
      const res = await app.inject({
        method: 'POST',
        url: `/v1/participants/${ITEM}/verify`,
        headers: { ...AUTH, 'if-match': '"stale-version"' },
        payload: {},
      });
      expect(res.statusCode).toBe(412);
      expect(errorOf(res)).toMatchObject({ code: 'PRECONDITION_FAILED' });
      expect(credentials.signed).toHaveLength(0);
    });

    it('428 for a weak or wildcard If-Match, which does not name the version reviewed', async () => {
      seedProfile(buildProfileVerification());
      for (const value of ['*', 'W/"abc"']) {
        const res = await app.inject({
          method: 'POST',
          url: `/v1/participants/${ITEM}/verify`,
          headers: { ...AUTH, 'if-match': value },
          payload: {},
        });
        expect(res.statusCode).toBe(428);
      }
      expect(credentials.signed).toHaveLength(0);
    });
  });

  describe('failures around the lookup and the signer', () => {
    it('500 when this environment has no Signals writer', async () => {
      _setSignalStackWriter(null);
      expect((await screen()).statusCode).toBe(500);
    });

    it('503 when the Signals lookup fails', async () => {
      vi.spyOn(writer, 'fetchDecryptedProfiles').mockResolvedValueOnce(
        err(new UpstreamError('down', { code: 'SIGNALSTACK_SERVER_ERROR' })),
      );
      const res = await screen();
      expect(res.statusCode).toBe(503);
      expect(errorOf(res)).toMatchObject({
        code: 'VERIFICATION_UNAVAILABLE',
        fields: { reason: 'lookup_failed' },
      });
    });

    it('leaves the verifier name out when the name lookup fails', async () => {
      seedProfile(
        buildProfileVerification({
          status: 'verified',
          verified_by: SS_ORG,
          verified_at: '2026-12-01T00:00:00Z',
        }),
      );
      vi.spyOn(userStore, 'namesBySignalstackOrgId').mockResolvedValueOnce({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const res = await screen();
      expect(res.statusCode).toBe(200);
      expect(res.json()).toMatchObject({ verified_by: SS_ORG, verified_by_name: null });
    });

    it("404 on verify when the profile is not this coordinator's", async () => {
      seedProfile(buildProfileVerification(), 'org_someone_else');
      const res = await verify('any');
      expect(res.statusCode).toBe(404);
    });

    it('409 NOT_VERIFIABLE when the coordinator has no organisation', async () => {
      seedCoordinator({ parentOrgId: null });
      const res = await verify('any');
      expect(res.statusCode).toBe(409);
      expect(errorOf(res).code).toBe('NOT_VERIFIABLE');
    });

    it("409 NOT_VERIFIABLE when the coordinator's organisation is gone", async () => {
      _setOrganisationStore(new OrganisationStoreFake());
      const res = await verify('any');
      expect(res.statusCode).toBe(409);
    });

    it('503 when the organisation read fails', async () => {
      vi.spyOn(orgs, 'findById').mockResolvedValueOnce({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const res = await verify('any');
      expect(res.statusCode).toBe(503);
    });

    it('503 when the coordinator read fails', async () => {
      vi.spyOn(userStore, 'findById').mockResolvedValueOnce({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      const res = await verify('any');
      expect(res.statusCode).toBe(503);
    });

    it('reads the Signals org id from the coordinator row when the token has none and the backfill fails', async () => {
      _setAccessTokenVerifier(async () => ({
        sub: 'kc-1',
        email: 'a@x.com',
        user_id: AGG_A,
        decision_made: 'approved',
        aggregator_type: ['seeker', 'provider'],
      }));
      vi.spyOn(writer, 'upsertAggregator').mockResolvedValue(
        err(new UpstreamError('down', { code: 'SIGNALSTACK_SERVER_ERROR' })),
      );
      seedProfile(buildProfileVerification());
      expect((await screen()).statusCode).toBe(200);

      seedCoordinator({ signalstackOrgId: null });
      const res = await screen();
      expect(errorOf(res).code).toBe('SIGNALSTACK_ORG_NOT_REGISTERED');
    });
  });
});
