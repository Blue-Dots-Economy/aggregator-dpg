/**
 * Tests for the campaign auth helpers — the org-scoped gate
 * (`requireCampaignCaller`) and the whole-network system gate
 * (`requireCampaignSystemAuth`).
 *
 * The matrix here is the specification for #692: the dump route has no org
 * scoping, so the calling identity is its only control, and BOTH directions
 * must hold — a coordinator token cannot reach the dump, and a system token
 * cannot reach the org-scoped PII routes. Each 403 case pins its
 * `fields.reason` too, not just the status: several fixtures are 403 for
 * different reasons (wrong azp vs. wrong username vs. no user_id), and
 * asserting status alone can't tell those apart or prove which gate fired.
 *
 * @module apps/api/campaign/__tests__/auth.test
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import type { FastifyRequest } from 'fastify';
import {
  assertNetworkCampaignConfig,
  requireCampaignCaller,
  requireCampaignSystemAuth,
} from '../auth.js';
import { _setAccessTokenVerifier, _resetJwks } from '../../services/auth/access-token.js';
import {
  _setActorResolver,
  ActorResolverFake,
  buildAdminActor,
  buildCoordinatorActor,
  buildNetworkAdminActor,
  NETWORK_ROOT_ORG_ID,
} from '../../services/auth/actor/index.js';
import { config } from '../../config.js';
import type { RouteAccess } from '../../services/authz/route-access.js';

/** Builds a request on a route declaring `rbac`. */
function routeReq(token: string, rbac?: RouteAccess): FastifyRequest {
  return {
    headers: { authorization: `Bearer ${token}` },
    routeOptions: { config: rbac ? { rbac } : {} },
  } as unknown as FastifyRequest;
}

/** Builds a minimal request carrying the given bearer token value. */
function req(token?: string): FastifyRequest {
  return {
    headers: token ? { authorization: `Bearer ${token}` } : {},
  } as unknown as FastifyRequest;
}

/** The campaign manager's own client_credentials token: the dump route's caller. */
const SYSTEM_CLAIMS = {
  sub: 'sa-uuid',
  azp: 'campaign-manager',
  preferred_username: 'service-account-campaign-manager',
};

const NO_AGGREGATOR_CLAIMS = {
  sub: 'other-uuid',
  azp: 'campaign-manager',
  preferred_username: 'someone@org.example',
};

const COORDINATOR_CLAIMS = {
  sub: 'human-uuid',
  azp: 'campaign-manager',
  preferred_username: 'coordinator@org.example',
  user_id: 'agg-1',
  signalstack_org_id: 'org_5d3b7fa4',
  email: 'coordinator@org.example',
};

/**
 * A service account that has been misprovisioned with org attributes — the
 * state the local realm was found in. It must still be rejected by the
 * org-scoped gate, which is exactly what the absence of `user_id`
 * cannot guarantee.
 */
const MISPROVISIONED_SYSTEM_CLAIMS = {
  ...SYSTEM_CLAIMS,
  user_id: 'agg-1',
  signalstack_org_id: 'org_5d3b7fa4',
};

/** A network admin token (no `user_id`). */
const NETWORK_ADMIN_CLAIMS = {
  sub: 'network-admin-sub',
  azp: 'campaign-manager',
  preferred_username: 'admin@network.example',
  email: 'admin@network.example',
};

const NETWORK_ADMIN_NO_EMAIL_CLAIMS = {
  sub: 'network-admin-sub',
  azp: 'campaign-manager',
  preferred_username: 'admin@network.example',
};

const NETWORK_SIGNALS_ORG = 'org_network_service';

/** The root organisation's owner: the network admin. */
const NETWORK_ADMIN = buildNetworkAdminActor();

const PORTAL_SERVICE_CLAIMS = {
  sub: 'bff-uuid',
  azp: 'aggregator-bff',
  preferred_username: 'service-account-aggregator-bff',
};

/**
 * A campaign-manager-azp token with no `preferred_username` claim at all —
 * the case `campaignDumpServiceAccount()`'s non-empty fallback exists to
 * protect against (an empty expected value would otherwise match this).
 */
const NO_USERNAME_CLAIMS = {
  sub: 'no-username-uuid',
  azp: 'campaign-manager',
};

describe('campaign auth', () => {
  beforeEach(() => {
    _resetJwks();
    _setActorResolver(new ActorResolverFake());
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'aggregator';
    _setAccessTokenVerifier(async (token) => {
      switch (token) {
        case 'system':
          return SYSTEM_CLAIMS;
        case 'no-aggregator':
          return NO_AGGREGATOR_CLAIMS;
        case 'coordinator':
          return COORDINATOR_CLAIMS;
        case 'misprovisioned':
          return MISPROVISIONED_SYSTEM_CLAIMS;
        case 'portal':
          return PORTAL_SERVICE_CLAIMS;
        case 'no-username':
          return NO_USERNAME_CLAIMS;
        case 'network-admin':
          return NETWORK_ADMIN_CLAIMS;
        case 'network-admin-no-email':
          return NETWORK_ADMIN_NO_EMAIL_CLAIMS;
        default:
          throw new Error('invalid token');
      }
    });
  });

  afterEach(() => {
    _setAccessTokenVerifier(null);
    _setActorResolver(null);
    delete process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT;
  });

  describe('requireCampaignSystemAuth', () => {
    it('accepts the campaign-manager service-account token', async () => {
      const result = await requireCampaignSystemAuth(req('system'));
      expect(result).toEqual({
        ok: true,
        context: {
          subject: 'sa-uuid',
          azp: 'campaign-manager',
          username: 'service-account-campaign-manager',
        },
      });
    });

    it('rejects a coordinator token on the same client with 403 — wrong username — and surfaces its subject', async () => {
      const result = await requireCampaignSystemAuth(req('coordinator'));
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a denial');
      expect(result.error).toMatchObject({ status: 403, fields: { reason: 'NOT_SYSTEM_CLIENT' } });
      // The token itself verified — the identity is known even though the
      // username match failed — so it must be surfaced for the route to log.
      expect(result.subject).toBe('human-uuid');
    });

    it('rejects a portal/BFF service token with 403 — wrong azp — with no subject to report', async () => {
      const result = await requireCampaignSystemAuth(req('portal'));
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a denial');
      expect(result.error).toMatchObject({ status: 403, fields: { reason: 'AZP_NOT_ALLOWED' } });
      // A disallowed azp is rejected inside verifyToken, before a `sub` is
      // ever extracted — never sent to the client, but also never generated.
      expect(result.subject).toBeUndefined();
    });

    it('rejects a missing token with 401 and no subject', async () => {
      const result = await requireCampaignSystemAuth(req());
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a denial');
      expect(result.error).toMatchObject({ status: 401 });
      expect(result.subject).toBeUndefined();
    });

    it('rejects an unverifiable token with 401 and no subject', async () => {
      const result = await requireCampaignSystemAuth(req('garbage'));
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a denial');
      expect(result.error).toMatchObject({ status: 401 });
      expect(result.subject).toBeUndefined();
    });

    it('rejects a token with no preferred_username claim at all, surfacing its subject', async () => {
      const result = await requireCampaignSystemAuth(req('no-username'));
      expect(result.ok).toBe(false);
      if (result.ok) throw new Error('expected a denial');
      expect(result.error).toMatchObject({ status: 403, fields: { reason: 'NOT_SYSTEM_CLIENT' } });
      expect(result.subject).toBe('no-username-uuid');
    });

    it('accepts a service account even when it carries stray org attributes', async () => {
      const result = await requireCampaignSystemAuth(req('misprovisioned'));
      if (!result.ok) throw new Error('expected success');
      expect(result.context.username).toBe('service-account-campaign-manager');
    });

    it('does not disable the gate when the expected username is empty', async () => {
      process.env.CAMPAIGN_DUMP_SERVICE_ACCOUNT = '';
      const denied = await requireCampaignSystemAuth(req('coordinator'));
      expect(denied.ok).toBe(false);
      if (denied.ok) throw new Error('expected a denial');
      expect(denied.error).toMatchObject({ status: 403, fields: { reason: 'NOT_SYSTEM_CLIENT' } });
      const result = await requireCampaignSystemAuth(req('system'));
      if (!result.ok) throw new Error('expected success');
      expect(result.context.username).toBe('service-account-campaign-manager');
    });
  });

  describe('requireCampaignCaller — coordinator and reverse direction', () => {
    it('accepts a coordinator token, scoped to its own Signals organisation', async () => {
      const caller = await requireCampaignCaller(req('coordinator'));
      expect(caller).toEqual({
        scope: 'aggregator',
        userId: 'agg-1',
        signalstackOrgId: 'org_5d3b7fa4',
        email: 'coordinator@org.example',
        subject: 'human-uuid',
        azp: 'campaign-manager',
      });
    });

    it('rejects a token without user_id that has no linked account with 403', async () => {
      await expect(
        requireCampaignCaller(routeReq('no-aggregator', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'ACCOUNT_NOT_LINKED' } });
    });

    it('rejects the system token with 403 (no user_id)', async () => {
      await expect(requireCampaignCaller(req('system'))).rejects.toMatchObject({ status: 403 });
    });

    it('rejects a system token given an org id by mistake with 403 SYSTEM_TOKEN_NOT_PERMITTED', async () => {
      await expect(requireCampaignCaller(req('misprovisioned'))).rejects.toMatchObject({
        status: 403,
        fields: { reason: 'SYSTEM_TOKEN_NOT_PERMITTED' },
      });
    });

    it('rejects a missing token with 401', async () => {
      await expect(requireCampaignCaller(req())).rejects.toMatchObject({ status: 401 });
    });
  });

  describe('requireCampaignCaller — network admin', () => {
    let resolver: ActorResolverFake;
    const previousActingOrg = config.SIGNALSTACK_ACTING_ORG_ID;

    beforeEach(() => {
      resolver = new ActorResolverFake();
      resolver.seed('network-admin-sub', NETWORK_ADMIN);
      _setActorResolver(resolver);
      config.SIGNALSTACK_ACTING_ORG_ID = NETWORK_SIGNALS_ORG;
    });

    afterEach(() => {
      _setActorResolver(null);
      config.SIGNALSTACK_ACTING_ORG_ID = previousActingOrg;
    });

    it('accepts the root owner, scoped to the network Signals organisation', async () => {
      const caller = await requireCampaignCaller(
        routeReq('network-admin', { capability: 'campaigns.run' }),
      );
      expect(caller).toEqual({
        scope: 'network',
        userId: NETWORK_ADMIN.userId,
        orgId: NETWORK_ROOT_ORG_ID,
        signalstackOrgId: NETWORK_SIGNALS_ORG,
        email: 'admin@network.example',
        subject: 'network-admin-sub',
        azp: 'campaign-manager',
      });
    });

    it('accepts the root owner on the read routes', async () => {
      const caller = await requireCampaignCaller(
        routeReq('network-admin', { capability: 'profiles.view' }),
      );
      expect(caller.signalstackOrgId).toBe(NETWORK_SIGNALS_ORG);
    });

    it('refuses a route that releases personal data (export) with 403 NOT_THROUGH_ROOT', async () => {
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'profiles.view_pii' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_THROUGH_ROOT' } });
    });

    it('fails closed on a route that declares no permission', async () => {
      await expect(requireCampaignCaller(routeReq('network-admin'))).rejects.toMatchObject({
        status: 403,
        fields: { reason: 'NOT_THROUGH_ROOT' },
      });
    });

    it('fails closed on a route that declares only an access level', async () => {
      await expect(
        requireCampaignCaller(routeReq('network-admin', { access: 'signed_in' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_THROUGH_ROOT' } });
    });

    it('refuses a route that accepts personal data among other permissions', async () => {
      await expect(
        requireCampaignCaller(
          routeReq('network-admin', { anyCapability: ['campaigns.run', 'profiles.view_pii'] }),
        ),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_THROUGH_ROOT' } });
    });

    it('accepts a route whose permissions are all allowed through the root', async () => {
      const caller = await requireCampaignCaller(
        routeReq('network-admin', { anyCapability: ['campaigns.run', 'profiles.view'] }),
      );
      expect(caller.scope).toBe('network');
    });

    it('refuses an admin that owns only an aggregator organisation', async () => {
      resolver.seed('network-admin-sub', buildAdminActor());
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_NETWORK_ADMIN' } });
    });

    it('refuses a login that resolves to a coordinator', async () => {
      resolver.seed('network-admin-sub', buildCoordinatorActor());
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_NETWORK_ADMIN' } });
    });

    it('refuses an inactive network admin', async () => {
      resolver.seed('network-admin-sub', { ...NETWORK_ADMIN, active: false });
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'ACCOUNT_INACTIVE' } });
    });

    it('answers 503 when the network Signals organisation is not configured', async () => {
      config.SIGNALSTACK_ACTING_ORG_ID = undefined;
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 503, code: 'CAMPAIGN_NOT_CONFIGURED' });
    });

    it('refuses a network admin token with no email claim', async () => {
      await expect(
        requireCampaignCaller(routeReq('network-admin-no-email', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'RECIPIENT_UNRESOLVED' } });
    });

    it('fails closed with 503 when the account lookup fails', async () => {
      resolver.failWith = 'db down';
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 503 });
    });

    it('refuses a personal-data route before any account lookup', async () => {
      resolver.failWith = 'must not be called';
      await expect(
        requireCampaignCaller(routeReq('network-admin', { capability: 'profiles.view_pii' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'NOT_THROUGH_ROOT' } });
    });

    it('still refuses the system token before any account lookup', async () => {
      resolver.failWith = 'must not be called';
      await expect(
        requireCampaignCaller(routeReq('system', { capability: 'campaigns.run' })),
      ).rejects.toMatchObject({ status: 403, fields: { reason: 'SYSTEM_TOKEN_NOT_PERMITTED' } });
    });
  });
});

describe('assertNetworkCampaignConfig', () => {
  const previousActingOrg = config.SIGNALSTACK_ACTING_ORG_ID;
  afterEach(() => {
    config.SIGNALSTACK_ACTING_ORG_ID = previousActingOrg;
  });

  it('throws when SIGNALSTACK_ACTING_ORG_ID is unset', () => {
    config.SIGNALSTACK_ACTING_ORG_ID = undefined;
    expect(() => assertNetworkCampaignConfig()).toThrow(/SIGNALSTACK_ACTING_ORG_ID/);
  });

  it('passes when it is set', () => {
    config.SIGNALSTACK_ACTING_ORG_ID = 'org_network';
    expect(() => assertNetworkCampaignConfig()).not.toThrow();
  });
});
