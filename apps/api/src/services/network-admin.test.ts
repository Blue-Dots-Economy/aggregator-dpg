/**
 * Tests for the boot step that gives each network admin a Keycloak login with
 * the `network_admin` realm role (#1269).
 *
 * @module apps/api/services/network-admin.test
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { campaignNetworkAdminEmails } from '../config.js';
import { logger } from '../logger.js';
import { IdpAdminFake } from './idp-admin/testing.js';
import type { IdpResult } from './idp-admin/interface.js';
import { ensureNetworkAdminUsers, NETWORK_ADMIN_REALM_ROLE } from './network-admin.js';

const ADMIN = 'admin@network.example';
const SECOND = 'second@team.example';

/** An IdP whose realm has no `network_admin` role, as on a realm nobody prepared. */
class IdpWithoutRole extends IdpAdminFake {
  override async assignRealmRole(): Promise<IdpResult<void>> {
    return { ok: false, error: { code: 'BAD_REQUEST', message: 'role lookup HTTP 404' } };
  }
}

describe('ensureNetworkAdminUsers', () => {
  let idp: IdpAdminFake;

  beforeEach(() => {
    idp = new IdpAdminFake();
    process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID = 'agg-network';
  });

  afterEach(() => {
    delete process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID;
  });

  async function userFor(email: string) {
    const found = await idp.findByEmail(email);
    if (!found.ok || !found.value) throw new Error('user not found');
    return found.value;
  }

  it('creates an enabled user with the role for every address', async () => {
    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN, SECOND])).toEqual([
      'created',
      'created',
    ]);

    for (const email of [ADMIN, SECOND]) {
      const user = await userFor(email);
      expect(user.enabled).toBe(true);
      expect(user.username).toBe(email);
      expect(user.firstName).toBe('Network');
      expect(user.lastName).toBe('Admin');
      expect(idp.rolesOf(user.id)).toEqual([NETWORK_ADMIN_REALM_ROLE]);
    }
  });

  it('reuses existing users and is idempotent across boots', async () => {
    await idp.createUser({ email: ADMIN });

    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN])).toEqual(['reused']);
    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN])).toEqual(['reused']);

    expect(idp.rolesOf((await userFor(ADMIN)).id)).toEqual([NETWORK_ADMIN_REALM_ROLE]);
  });

  it('leaves an existing disabled user disabled', async () => {
    await idp.createUser({ email: ADMIN, enabled: false });

    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN])).toEqual(['reused']);
    expect((await userFor(ADMIN)).enabled).toBe(false);
  });

  it('never gives the role to a coordinator login, and still sets up the others', async () => {
    await idp.createUser({ email: ADMIN, attributes: { aggregator_id: 'agg-1' } });

    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN, SECOND])).toEqual([
      'skipped',
      'created',
    ]);
    expect(idp.rolesOf((await userFor(ADMIN)).id)).toEqual([]);
    expect(idp.rolesOf((await userFor(SECOND)).id)).toEqual([NETWORK_ADMIN_REALM_ROLE]);
  });

  it('does nothing, and never builds the adapter, when network campaigns are off', async () => {
    delete process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID;
    const getIdp = () => {
      throw new Error('must not be called');
    };

    expect(await ensureNetworkAdminUsers(getIdp, [ADMIN])).toEqual([]);
  });

  it('warns when addresses are set but CAMPAIGN_NETWORK_AGGREGATOR_ID is not', async () => {
    delete process.env.CAMPAIGN_NETWORK_AGGREGATOR_ID;
    const warnSpy = vi.spyOn(logger, 'warn');

    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN])).toEqual([]);
    expect(warnSpy).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'skipped', reason: 'NO_NETWORK_AGGREGATOR_ID' }),
    );
    warnSpy.mockRestore();
  });

  it('does nothing when no address is configured', async () => {
    const getIdp = () => {
      throw new Error('must not be called');
    };

    expect(await ensureNetworkAdminUsers(getIdp, [])).toEqual([]);
  });

  it('reports a Keycloak failure for one address and carries on with the next', async () => {
    idp.failOnce({ code: 'IDP_UNAVAILABLE', message: 'down' });

    expect(await ensureNetworkAdminUsers(() => idp, [ADMIN, SECOND])).toEqual([
      'failed',
      'created',
    ]);
  });

  it('reports failure when the user cannot be created', async () => {
    const failing = new IdpAdminFake();
    failing.createUser = async () => ({
      ok: false,
      error: { code: 'IDP_UNAVAILABLE', message: 'down' },
    });

    expect(await ensureNetworkAdminUsers(() => failing, [ADMIN])).toEqual(['failed']);
  });

  it('reports failure when the realm has no network_admin role', async () => {
    expect(await ensureNetworkAdminUsers(() => new IdpWithoutRole(), [ADMIN])).toEqual(['failed']);
  });
});

describe('campaignNetworkAdminEmails', () => {
  afterEach(() => {
    delete process.env.CAMPAIGN_NETWORK_ADMIN_EMAILS;
  });

  it('reads a comma-separated list, lower-cased and de-duplicated', () => {
    process.env.CAMPAIGN_NETWORK_ADMIN_EMAILS =
      ' Admin@Network.example, second@team.example,admin@network.example ';

    expect(campaignNetworkAdminEmails()).toEqual([ADMIN, SECOND]);
  });

  it('is empty when unset or blank', () => {
    expect(campaignNetworkAdminEmails()).toEqual([]);
    process.env.CAMPAIGN_NETWORK_ADMIN_EMAILS = ' ';
    expect(campaignNetworkAdminEmails()).toEqual([]);
  });
});
