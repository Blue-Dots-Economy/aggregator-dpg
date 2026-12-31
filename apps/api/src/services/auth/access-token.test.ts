/**
 * Tests for the approval gate and the coordinator's organisation on the context.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { requireApproved, _setAccessTokenVerifier, _resetJwks } from './access-token.js';
import { _setIdentityStore } from '../identity-store/index.js';
import { IdentityStoreFake } from '../identity-store/testing.js';
import { _resetRecordedIdentities } from '../identity-store/record.js';
import { _resetLoginOrgCache } from './login-org.js';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../user-store/index.js';
import { IdpAdminFake, KC_ATTR, _setIdpAdmin } from '../idp-admin/index.js';

const userId = '11111111-1111-1111-1111-111111111111';
/** The organisation on the coordinator's row. */
const ORG = '22222222-2222-4222-8222-222222222222';
/** The organisation the token names. */
const TOKEN_ORG = '33333333-3333-4333-8333-333333333333';

function makeReq(claims: Record<string, unknown>): FastifyRequest {
  _setAccessTokenVerifier(async () => claims);
  return {
    headers: { authorization: 'Bearer stub' },
  } as unknown as FastifyRequest;
}

describe('requireApproved', () => {
  let store: UserStoreFake;
  let idp: IdpAdminFake;
  let kcUserId: string;

  /** An approved coordinator's request with these extra claims. */
  const approvedReq = (claims: Record<string, unknown>) =>
    makeReq({ sub: kcUserId, user_id: userId, decision_made: 'approved', ...claims });

  beforeEach(async () => {
    _resetJwks();
    _resetLoginOrgCache();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'bluedots';

    store = new UserStoreFake();
    store.seed([
      buildCoordinator({
        id: userId,
        orgSlug: 'trrain-abcd',
        name: 'TRRAIN',
        status: 'active',
        parentOrgId: ORG,
      }),
    ]);
    _setUserStore(store);

    idp = new IdpAdminFake();
    const created = await idp.createUser({
      email: 'asha@trrain.org',
      attributes: {
        user_id: userId,
        decision_made: 'approved',
      },
      enabled: true,
    });
    if (!created.ok) throw new Error('seed kc user failed');
    kcUserId = created.value.id;
    _setIdpAdmin(idp);
  });

  afterEach(() => {
    _setUserStore(null);
    _setIdpAdmin(null);
    _setAccessTokenVerifier(null);
  });

  it('uses the organisation the token names, without reading the row', async () => {
    const read = vi.spyOn(store, 'findById');
    const write = vi.spyOn(idp, 'setAttributes');
    const result = await requireApproved(approvedReq({ signals_acting_orgs: [TOKEN_ORG] }));
    expect(result.ok && result.context.orgId).toBe(TOKEN_ORG);
    expect(read).not.toHaveBeenCalled();
    expect(write).not.toHaveBeenCalled();
  });

  it.each([
    ['no organisation', {}],
    ['a value that is not an organisation id', { signals_acting_orgs: ['org_old'] }],
    ['two organisations', { signals_acting_orgs: [TOKEN_ORG, ORG] }],
  ])('reads the row and saves it on the login for a token with %s', async (_label, claims) => {
    const result = await requireApproved(approvedReq(claims));
    expect(result.ok && result.context.orgId).toBe(ORG);
    const after = await idp.findById(kcUserId);
    expect(after.ok && after.value?.attributes?.[KC_ATTR.ORG_ID]).toEqual([ORG]);
  });

  it('keeps the organisation for the request when saving it on the login fails', async () => {
    vi.spyOn(idp, 'setAttributes').mockResolvedValue({
      ok: false,
      error: { code: 'IDP_UNAVAILABLE', message: 'down' },
    });
    const result = await requireApproved(approvedReq({}));
    expect(result.ok && result.context.orgId).toBe(ORG);
  });

  it('lets the request through without an organisation when the row cannot be read', async () => {
    vi.spyOn(store, 'findById').mockResolvedValue({
      ok: false,
      error: { code: 'DB_UNAVAILABLE', message: 'down' },
    });
    const write = vi.spyOn(idp, 'setAttributes');
    const result = await requireApproved(approvedReq({}));
    expect(result.ok).toBe(true);
    expect(result.ok && result.context.orgId).toBeUndefined();
    expect(write).not.toHaveBeenCalled();
  });

  it("records the coordinator's login on an approved request", async () => {
    const identities = new IdentityStoreFake();
    _setIdentityStore(identities);
    _resetRecordedIdentities();
    await requireApproved(approvedReq({ signals_acting_orgs: [TOKEN_ORG] }));
    expect(identities.all()).toEqual([
      { userId, userType: 'coordinator', provider: 'keycloak', subject: kcUserId },
    ]);
    _setIdentityStore(null);
  });

  it('rejects with NOT_APPROVED when decision_made is pending', async () => {
    const req = makeReq({
      sub: kcUserId,
      user_id: userId,
      decision_made: 'pending',
    });

    const result = await requireApproved(req);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.error.code).toBe('NOT_APPROVED');
  });

  it('reads a multivalued aggregator_type claim into serves', async () => {
    const result = await requireApproved(
      makeReq({
        sub: kcUserId,
        user_id: userId,
        aggregator_type: ['seeker', 'provider', 'seeker', ''],
        decision_made: 'approved',
        signals_acting_orgs: [TOKEN_ORG],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.context.serves).toEqual(['seeker', 'provider']);
  });

  it('reads a single-string aggregator_type claim as a one-item list', async () => {
    const result = await requireApproved(
      makeReq({
        sub: kcUserId,
        user_id: userId,
        aggregator_type: 'seeker',
        decision_made: 'approved',
        signals_acting_orgs: [TOKEN_ORG],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.context.serves).toEqual(['seeker']);
  });

  it('reads a missing aggregator_type claim as no profile type', async () => {
    const result = await requireApproved(
      makeReq({
        sub: kcUserId,
        user_id: userId,
        decision_made: 'approved',
        signals_acting_orgs: [TOKEN_ORG],
      }),
    );
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.context.serves).toEqual([]);
  });
});
