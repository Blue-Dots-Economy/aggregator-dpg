/**
 * Tests for keeping a shared login's Signals org in step with its coordinator
 * account (aggregator-dpg#1280).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { IdpAdminFake, _setIdpAdmin } from '../idp-admin/index.js';
import { KC_ATTR } from '../idp-admin/attributes.js';
import { _resetLoginOrgCache, syncLoginOrg } from './login-org.js';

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
