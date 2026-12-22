/**
 * Tests for keeping a shared login's Signals org in step with its coordinator
 * account (aggregator-dpg#1280).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdpAdminFake, _setIdpAdmin } from '../idp-admin/index.js';
import { KC_ATTR } from '../idp-admin/attributes.js';
import { _setIdentityStore } from '../identity-store/index.js';
import { IdentityStoreFake } from '../identity-store/testing.js';
import { IDP_PROVIDER } from '../idp-admin/provider.js';
import {
  _resetLoginOrgCache,
  clearLoginOrgIfUnlinked,
  clearLoginOrgOf,
  syncLoginOrg,
} from './login-org.js';

describe('syncLoginOrg', () => {
  let idp: IdpAdminFake;
  let sub: string;

  beforeEach(async () => {
    idp = new IdpAdminFake();
    _setIdpAdmin(idp);
    _resetLoginOrgCache();
    const created = await idp.createUser({ email: 'owner@example.org' });
    if (!created.ok) throw new Error('seed failed');
    sub = created.value.id;
  });
  afterEach(() => _setIdpAdmin(null));

  it("stamps the coordinator account's org on the login when the token lacks it", async () => {
    const set = vi.spyOn(idp, 'setAttributes');
    expect(await syncLoginOrg(sub, 'org-a', undefined)).toBe('written');
    expect(set).toHaveBeenCalledWith(sub, { [KC_ATTR.SIGNALSTACK_ORG_ID]: 'org-a' });
    const user = await idp.findById(sub);
    expect(user.ok && user.value?.attributes?.[KC_ATTR.SIGNALSTACK_ORG_ID]).toEqual(['org-a']);
  });

  it('does nothing when the token already carries that org', async () => {
    const set = vi.spyOn(idp, 'setAttributes');
    expect(await syncLoginOrg(sub, 'org-a', 'org-a')).toBe('unchanged');
    expect(set).not.toHaveBeenCalled();
  });

  it('clears a stale org when the account no longer has one', async () => {
    const set = vi.spyOn(idp, 'setAttributes');
    expect(await syncLoginOrg(sub, null, 'org-a')).toBe('written');
    expect(set).toHaveBeenCalledWith(sub, { [KC_ATTR.SIGNALSTACK_ORG_ID]: null });
  });

  it('writes once per login and org until the token catches up', async () => {
    const set = vi.spyOn(idp, 'setAttributes');
    await syncLoginOrg(sub, 'org-a', undefined);
    expect(await syncLoginOrg(sub, 'org-a', undefined)).toBe('unchanged');
    expect(set).toHaveBeenCalledTimes(1);
  });

  it('reports a failed write and retries on the next call', async () => {
    const set = vi
      .spyOn(idp, 'setAttributes')
      .mockResolvedValueOnce({ ok: false, error: { code: 'IDP_UNAVAILABLE', message: 'down' } });
    expect(await syncLoginOrg(sub, 'org-a', undefined)).toBe('failed');
    expect(await syncLoginOrg(sub, 'org-a', undefined)).toBe('written');
    expect(set).toHaveBeenCalledTimes(2);
  });

  it('skips when no Keycloak admin client is configured', async () => {
    _setIdpAdmin(null);
    const saved = process.env.KEYCLOAK_URL;
    delete process.env.KEYCLOAK_URL;
    try {
      expect(await syncLoginOrg(sub, 'org-a', undefined)).toBe('failed');
    } finally {
      if (saved !== undefined) process.env.KEYCLOAK_URL = saved;
    }
  });
});

describe('clearing a login whose coordinator account went away', () => {
  let idp: IdpAdminFake;
  let identities: IdentityStoreFake;
  let shared: string;
  let own: string;

  beforeEach(async () => {
    idp = new IdpAdminFake();
    _setIdpAdmin(idp);
    identities = new IdentityStoreFake();
    _setIdentityStore(identities);
    _resetLoginOrgCache();
    const a = await idp.createUser({ email: 'owner@example.org' });
    const b = await idp.createUser({ email: 'coord@example.org' });
    if (!a.ok || !b.ok) throw new Error('seed failed');
    shared = a.value.id;
    own = b.value.id;
    await idp.setAttributes(shared, { [KC_ATTR.SIGNALSTACK_ORG_ID]: 'org-a' });
    await idp.setAttributes(own, {
      [KC_ATTR.SIGNALSTACK_ORG_ID]: 'org-b',
      [KC_ATTR.USER_ID]: 'coord-own',
    });
    identities.seed([
      { userId: 'admin-1', userType: 'admin', provider: IDP_PROVIDER, subject: shared },
      { userId: 'coord-1', userType: 'coordinator', provider: IDP_PROVIDER, subject: shared },
      { userId: 'admin-2', userType: 'admin', provider: IDP_PROVIDER, subject: own },
      { userId: 'coord-own', userType: 'coordinator', provider: IDP_PROVIDER, subject: own },
    ]);
  });
  afterEach(() => {
    _setIdpAdmin(null);
    _setIdentityStore(null);
  });

  it("clears a shared login's org and leaves a coordinator's own login alone", async () => {
    expect(await clearLoginOrgOf(['coord-1', 'coord-own', 'nobody'])).toBe(1);
    const s = await idp.findById(shared);
    const o = await idp.findById(own);
    expect(s.ok && s.value?.attributes?.[KC_ATTR.SIGNALSTACK_ORG_ID]).toBeFalsy();
    expect(o.ok && o.value?.attributes?.[KC_ATTR.SIGNALSTACK_ORG_ID]).toEqual(['org-b']);
  });

  it('clears an unlinked login, and keeps a login that still holds a coordinator', async () => {
    expect(await clearLoginOrgIfUnlinked(shared, 'org-a')).toBe('unchanged');
    const gone = await idp.createUser({ email: 'gone@example.org' });
    if (!gone.ok) throw new Error('seed failed');
    expect(await clearLoginOrgIfUnlinked(gone.value.id, 'org-a')).toBe('written');
    expect(await clearLoginOrgIfUnlinked(gone.value.id, undefined)).toBe('unchanged');
  });
});
