import { describe, expect, it } from 'vitest';
import {
  can,
  canInvite,
  canManageOrg,
  canOnboardOrgsUnder,
  canViewCoordinators,
  coordinatorsHref,
  needsHomeOrgSetup,
  networkAdminOrgId,
  ownProfileOrgId,
  selfAddOrgs,
} from '@/lib/capabilities';
import type { MeOrg, MeResponse } from '@aggregator-dpg/shared-primitives/user-org';

describe('can', () => {
  it('allows everything when access control is off', () => {
    expect(can(null, 'profiles.view_pii')).toBe(true);
    expect(can(undefined, 'org.manage')).toBe(true);
  });

  it('allows only listed capabilities otherwise', () => {
    expect(can(['profiles.view'], 'profiles.view')).toBe(true);
    expect(can(['profiles.view'], 'profiles.view_pii')).toBe(false);
    expect(can([], 'profiles.view')).toBe(false);
  });
});

describe('canManageOrg', () => {
  const root = { id: 'root', org_type: 'network_facilitator' };
  const owned = { id: 'own', org_type: 'aggregator', capabilities: ['org.manage'] };

  it('with access control off, allows an owner its own orgs only, the network admin included', () => {
    expect(canManageOrg({ capabilities: null, orgs: [root] }, 'any')).toBe(false);
    expect(canManageOrg({ capabilities: null, orgs: [root] }, 'root')).toBe(false);
    expect(canManageOrg({ capabilities: null, orgs: [owned] }, 'own')).toBe(true);
    // An org below the owner's own is only viewed.
    expect(canManageOrg({ capabilities: null, orgs: [owned] }, 'below')).toBe(false);
  });

  it('allows only organisations where org.manage is held', () => {
    const me = {
      capabilities: ['org.manage'],
      orgs: [{ ...root, capabilities: ['orgs.onboard'] }, owned],
    };
    expect(canManageOrg(me, 'own')).toBe(true);
    expect(canManageOrg(me, 'other')).toBe(false);
  });

  it('reaches no other organisation through org.manage held in the root (#873)', () => {
    const me = { capabilities: ['org.manage'], orgs: [{ ...root, capabilities: ['org.manage'] }] };
    expect(canManageOrg(me, 'other')).toBe(false);
  });

  it('treats missing per-organisation capabilities as not held', () => {
    expect(
      canManageOrg({ capabilities: [], orgs: [{ id: 'own', org_type: 'aggregator' }] }, 'own'),
    ).toBe(false);
  });
});

describe('canInvite', () => {
  const root = { id: 'root', org_type: 'network_facilitator' };
  const dflt = {
    id: 'dflt',
    org_type: 'aggregator',
    is_default: true,
    capabilities: ['org.manage'],
  };
  const real = {
    id: 'real',
    org_type: 'aggregator',
    is_default: false,
    capabilities: ['org.manage'],
  };

  it('is offered when access control is off', () => {
    expect(canInvite({ capabilities: null, orgs: [] })).toBe(true);
  });

  it('is not offered to a network admin that manages only the Default org', () => {
    const me = {
      capabilities: ['org.manage'],
      orgs: [{ ...root, capabilities: ['orgs.onboard'] }, dflt],
    };
    expect(canInvite(me)).toBe(false);
  });

  it('is offered for a managed org that takes invites, not for org.manage in the root alone', () => {
    expect(canInvite({ capabilities: ['org.manage'], orgs: [real] })).toBe(true);
    expect(
      canInvite({
        capabilities: ['org.manage'],
        orgs: [{ ...root, capabilities: ['org.manage'] }],
      }),
    ).toBe(false);
  });

  it('is offered to a network admin that manages the network admin org', () => {
    const nao = { ...real, id: 'nao', is_network_admin_org: true };
    const me = {
      capabilities: ['org.manage'],
      orgs: [{ ...root, capabilities: ['orgs.onboard'] }, dflt, nao],
    };
    expect(canInvite(me)).toBe(true);
  });
});

describe('canViewCoordinators', () => {
  it('admits the network admin only when it manages the network admin org', () => {
    const nao = {
      id: 'nao',
      org_type: 'aggregator',
      is_network_admin_org: true,
      capabilities: ['org.manage'],
    };
    expect(
      canViewCoordinators({ capabilities: ['org.manage'], orgs: [nao], is_network_admin: true }),
    ).toBe(true);
    expect(
      canViewCoordinators({
        capabilities: ['org.manage'],
        orgs: [{ ...nao, capabilities: ['profiles.view'] }],
        is_network_admin: true,
      }),
    ).toBe(false);
  });

  it('admits an org admin, not a network admin without its team org, nor others', () => {
    expect(canViewCoordinators({ capabilities: ['org.manage'], orgs: [] })).toBe(true);
    expect(canViewCoordinators({ capabilities: ['network.administer'], orgs: [] })).toBe(false);
    expect(
      canViewCoordinators({ capabilities: ['org.manage'], orgs: [], is_network_admin: true }),
    ).toBe(false);
    expect(canViewCoordinators({ capabilities: ['profiles.view'], orgs: [] })).toBe(false);
    expect(canViewCoordinators({ capabilities: null, orgs: [] })).toBe(true);
  });
});

describe('coordinatorsHref', () => {
  const org = (id: string, over: { org_type?: string; is_default?: boolean } = {}) => ({
    id,
    org_type: 'aggregator',
    is_default: false,
    ...over,
  });

  it('sends an owner of one organisation to the console home', () => {
    expect(coordinatorsHref({ is_network_admin: false, orgs: [org('a')] })).toBe('/console');
  });

  it('sends an owner of several organisations to the coordinators page', () => {
    expect(coordinatorsHref({ is_network_admin: false, orgs: [org('a'), org('b')] })).toBe(
      '/console/coordinators',
    );
  });

  it('sends the network admin to the coordinators page', () => {
    expect(coordinatorsHref({ is_network_admin: true, orgs: [org('a')] })).toBe(
      '/console/coordinators',
    );
  });

  it('does not count the Default organisation', () => {
    expect(
      coordinatorsHref({ is_network_admin: false, orgs: [org('d', { is_default: true })] }),
    ).toBe('/console/coordinators');
  });
});

describe('ownProfileOrgId', () => {
  const org = (id: string, over: { org_type?: string; is_default?: boolean } = {}) => ({
    id,
    org_type: 'aggregator',
    is_default: false,
    ...over,
  });

  it('is the one organisation an owner owns, Default left out', () => {
    expect(
      ownProfileOrgId({
        is_network_admin: false,
        capabilities: null,
        orgs: [org('a'), org('d', { is_default: true })],
      }),
    ).toBe('a');
  });

  it('is null for the network admin and for an owner of several organisations', () => {
    expect(
      ownProfileOrgId({
        is_network_admin: true,
        capabilities: null,
        orgs: [org('root', { org_type: 'network_facilitator' })],
      }),
    ).toBeNull();
    expect(
      ownProfileOrgId({ is_network_admin: false, capabilities: null, orgs: [org('a'), org('b')] }),
    ).toBeNull();
  });
});

describe('canOnboardOrgsUnder', () => {
  const root = { id: 'root', org_type: 'network_facilitator', capabilities: ['orgs.onboard'] };
  const dflt = {
    id: 'dflt',
    org_type: 'aggregator',
    is_default: true,
    capabilities: ['orgs.onboard'],
  };
  const own = {
    id: 'own',
    org_type: 'aggregator',
    is_default: false,
    capabilities: ['orgs.onboard'],
  };
  const noOnboard = {
    id: 'x',
    org_type: 'aggregator',
    is_default: false,
    capabilities: ['org.manage'],
  };

  it('offers the network and an aggregator organisation that holds orgs.onboard', () => {
    expect(canOnboardOrgsUnder({ capabilities: ['orgs.onboard'] }, root)).toBe(true);
    expect(canOnboardOrgsUnder({ capabilities: ['orgs.onboard'] }, own)).toBe(true);
  });

  it('never offers the Default organisation', () => {
    expect(canOnboardOrgsUnder({ capabilities: null }, dflt)).toBe(false);
  });

  it('does not offer an organisation without orgs.onboard', () => {
    expect(canOnboardOrgsUnder({ capabilities: ['org.manage'] }, noOnboard)).toBe(false);
  });

  it('offers any organisation that takes invites when access control is off', () => {
    expect(canOnboardOrgsUnder({ capabilities: null }, noOnboard)).toBe(true);
  });
});

describe('selfAddOrgs', () => {
  const owned = (id: string, over: Partial<MeOrg> = {}): MeOrg => ({
    id,
    name: `Org ${id}`,
    slug: id,
    org_type: 'aggregator',
    role: 'owner',
    is_default: false,
    is_network_admin_org: false,
    capabilities: ['org.manage'],
    ...over,
  });
  const me = (orgs: MeOrg[], over: Partial<MeResponse> = {}): MeResponse => ({
    kind: 'admin',
    user: { id: 'u', contact: { name: null, email: 'o@a.org', phone: null } },
    orgs,
    is_network_admin: false,
    capabilities: ['org.manage'],
    own_coordinator_account_id: null,
    ...over,
  });

  it('offers an owner without a coordinator account their aggregator organisations', () => {
    expect(selfAddOrgs(me([owned('a'), owned('b')]))).toEqual([
      { id: 'a', name: 'Org a' },
      { id: 'b', name: 'Org b' },
    ]);
  });

  it('offers nothing once the owner has a coordinator account', () => {
    const acct = '00000000-0000-4000-8000-0000000000aa';
    expect(selfAddOrgs(me([owned('a')], { own_coordinator_account_id: acct }))).toEqual([]);
  });

  it('offers nothing to a coordinator', () => {
    expect(selfAddOrgs(me([owned('a')], { kind: 'coordinator' }))).toEqual([]);
  });

  it('offers the network admin, and any owner of the root, only the network admin org', () => {
    const root = owned('root', { org_type: 'network_facilitator' });
    const nao = owned('nao', { is_network_admin_org: true });
    const dflt = owned('dflt', { is_default: true });
    expect(selfAddOrgs(me([owned('a')], { is_network_admin: true }))).toEqual([]);
    expect(selfAddOrgs(me([root, owned('a')]))).toEqual([]);
    expect(selfAddOrgs(me([root, dflt, owned('a'), nao], { is_network_admin: true }))).toEqual([
      { id: 'nao', name: 'Org nao' },
    ]);
  });

  it('leaves out the Default organisation, a member organisation and one not managed', () => {
    const orgs = [
      owned('dflt', { is_default: true }),
      owned('member', { role: 'member' }),
      owned('viewed', { capabilities: ['profiles.view'] }),
      owned('a'),
    ];
    expect(selfAddOrgs(me(orgs))).toEqual([{ id: 'a', name: 'Org a' }]);
  });

  it('offers every owned organisation when access control is off', () => {
    expect(selfAddOrgs(me([owned('a', { capabilities: null })], { capabilities: null }))).toEqual([
      { id: 'a', name: 'Org a' },
    ]);
  });
});

describe('networkAdminOrgId', () => {
  it('finds the network admin org only when the caller manages it', () => {
    const nao = { id: 'nao', org_type: 'aggregator', is_network_admin_org: true };
    expect(networkAdminOrgId({ capabilities: null, orgs: [nao] })).toBe('nao');
    expect(
      networkAdminOrgId({ capabilities: [], orgs: [{ ...nao, capabilities: ['org.manage'] }] }),
    ).toBe('nao');
    expect(
      networkAdminOrgId({ capabilities: [], orgs: [{ ...nao, capabilities: [] }] }),
    ).toBeNull();
    expect(networkAdminOrgId({ capabilities: null, orgs: [] })).toBeNull();
  });
});

describe('needsHomeOrgSetup', () => {
  const root = { id: 'root', org_type: 'network_facilitator' };
  const home = { id: 'home', org_type: 'aggregator', is_network_admin_org: true };

  it('is true only for a network admin without its team org', () => {
    expect(needsHomeOrgSetup({ is_network_admin: true, orgs: [root] })).toBe(true);
    expect(needsHomeOrgSetup({ is_network_admin: true, orgs: [root, home] })).toBe(false);
    expect(needsHomeOrgSetup({ is_network_admin: false, orgs: [] })).toBe(false);
  });
});
