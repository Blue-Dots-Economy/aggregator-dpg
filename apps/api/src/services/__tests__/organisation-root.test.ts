import { afterEach, beforeEach, describe, it, expect, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { IdpAdminFake } from '../idp-admin/testing.js';
import { KC_ATTR, OWNER_CREATED_BY, OWNER_REALM_ROLE } from '../idp-admin/index.js';
import {
  IdentityMismatchError,
  IdentityTakenError,
  linkIdentity,
} from '../../db/account-writes.js';
import { logger } from '../../logger.js';
import type * as AccountWrites from '../../db/account-writes.js';
import type * as ContactWrites from '../../db/contact-writes.js';
import {
  PLACEHOLDER_OWNER_EMAIL,
  dbRootIdpRecorder,
  ensureRootOrganisation,
  mirrorRootOrganisations,
  provisionRootIdp,
  reconcileRootOrganisations,
  rootConfigFrom,
  type RootConfig,
  type RootIdpRecorder,
  type RootOrgState,
} from '../organisation-root.js';

/** A user row the fake database knows: its contact email and IdP link. */
interface FakeUser {
  email: string;
  subject: string | null;
  /** Set for a coordinator account. */
  coordinator?: boolean;
  /** Set when that coordinator account is in the network admin's home org. */
  inHomeOrg?: boolean;
  /** Set when that coordinator account is inactive. */
  inactive?: boolean;
}

/** One `organisations` row of the fake database. */
interface FakeOrg {
  id: string;
  type: 'network_facilitator' | 'aggregator';
  slug: string;
  name: string;
  legalName: string | null;
  kcGroupId: string | null;
  owner: string;
}

/** State behind the SQL-matching fake executor. */
interface FakeState {
  hasTable: boolean;
  orgs: FakeOrg[];
  users: Map<string, FakeUser>;
  /** email → contact id. */
  contacts: Map<string, string>;
  /** Slugs held by another live org. */
  takenSlugs: string[];
  /** Users the reconcile asked to release. */
  released: string[];
  /** Coordinator accounts: their owner's admin account (same contact), org and status. */
  coordinators?: Array<{ id: string; sameContactAs: string; orgId: string; status: string }>;
  sql: string[];
  /** When set, every statement rejects with it. */
  failWith?: unknown;
}

const h = vi.hoisted(() => ({ state: null as FakeState | null }));
const clearLoginOrgOf = vi.hoisted(() => vi.fn(async (_ids: readonly string[]) => 0));
vi.mock('../auth/login-org.js', () => ({ clearLoginOrgOf }));

vi.mock('../../db/client.js', () => ({ getDb: () => fakeDb(h.state!) }));
vi.mock('../../db/contact-writes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof ContactWrites>()),
  linkContact: vi.fn(async (_tx: unknown, input: { email: string }) => {
    const id = `c-${input.email}`;
    h.state!.contacts.set(input.email, id);
    return id;
  }),
}));
vi.mock('../../db/account-writes.js', async (importOriginal) => ({
  ...(await importOriginal<typeof AccountWrites>()),
  linkAdminAccount: vi.fn(async (_tx: unknown, contactId: string) => {
    const id = `admin-${contactId}`;
    const email = [...h.state!.contacts].find(([, c]) => c === contactId)?.[0] ?? '';
    if (!h.state!.users.has(id)) {
      h.state!.users.set(id, { email, subject: null });
    }
    return id;
  }),
  linkIdentity: vi.fn(async () => 'linked'),
}));

const dialect = new PgDialect();

/**
 * A Drizzle stand-in that answers the reconcile's statements from
 * {@link FakeState}, matched on the rendered SQL text.
 */
function fakeDb(state: FakeState) {
  const orgById = (id: unknown) => state.orgs.find((o) => o.id === id);
  /** The root owner's email, as the owner check's subquery reads it. */
  const rootOwnerEmail = () => {
    const root = state.orgs.find((o) => o.type === 'network_facilitator');
    return root ? state.users.get(root.owner)?.email : undefined;
  };
  const answer = (text: string, params: unknown[]): Array<Record<string, unknown>> => {
    if (/DELETE FROM users/.test(text)) {
      state.released.push(params[0] as string);
      const owns = state.orgs.some((o) => o.owner === params[0]);
      return owns ? [] : [{ id: params[0] }];
    }
    if (/AS coordinator\b/.test(text)) {
      const email = params[0] as string;
      return [
        {
          coordinator: [...state.users.values()].some(
            (u) =>
              u.email === email &&
              u.coordinator &&
              !(u.inHomeOrg && (u.inactive || u.email === rootOwnerEmail())),
          ),
        },
      ];
    }
    if (/to_regclass/.test(text)) return [{ t: state.hasTable ? 'organisations' : null }];
    if (/UPDATE users c SET status = 'inactive'/.test(text)) {
      const hit = (state.coordinators ?? []).filter(
        (c) => c.sameContactAs === params[0] && c.orgId === params[1] && c.status !== 'inactive',
      );
      for (const c of hit) c.status = 'inactive';
      return hit.map((c) => ({ id: c.id }));
    }
    if (/FROM organisations o\s+JOIN users u/.test(text)) {
      const slug = params.at(-1);
      const org = /network_facilitator/.test(text)
        ? state.orgs.find((o) => o.type === 'network_facilitator')
        : state.orgs.find((o) => o.type === 'aggregator' && o.slug === slug);
      const user = org && state.users.get(org.owner);
      if (!org || !user) return [];
      return [
        {
          id: org.id,
          slug: org.slug,
          name: org.name,
          kc_group_id: org.kcGroupId,
          org_owner: org.owner,
          email: user.email,
          subject: user.subject,
        },
      ];
    }
    if (/SELECT 1 FROM organisations/.test(text)) {
      return state.takenSlugs.includes(params[0] as string) ? [{ one: 1 }] : [];
    }
    const set = /UPDATE organisations SET (\w+)/.exec(text);
    const org = set && orgById(params[1]);
    if (set && org) {
      const v = params[0] as string;
      if (set[1] === 'slug') org.slug = v;
      if (set[1] === 'name') org.name = v;
      if (set[1] === 'legal_name') org.legalName = v;
      if (set[1] === 'org_owner') org.owner = v;
      if (set[1] === 'kc_group_id') org.kcGroupId = v;
      return [];
    }
    if (/SELECT id FROM contact/.test(text)) {
      const id = state.contacts.get(params[0] as string);
      return id ? [{ id }] : [];
    }
    return [];
  };
  const db = {
    execute: (q: SQL) => {
      const { sql, params } = dialect.sqlToQuery(q);
      state.sql.push(sql);
      if (state.failWith) return Promise.reject(state.failWith);
      return Promise.resolve({ rows: answer(sql, params) });
    },
    transaction: <T>(fn: (tx: unknown) => Promise<T>) => fn(db),
  };
  return db;
}

/** A freshly migrated database: the root owned by the placeholder account. */
function migratedState(over: Partial<FakeState> = {}): FakeState {
  return {
    hasTable: true,
    orgs: [
      {
        id: 'root-1',
        type: 'network_facilitator',
        slug: 'network',
        name: 'Network',
        legalName: null,
        kcGroupId: null,
        owner: 'u-ph',
      },
    ],
    users: new Map([['u-ph', { email: PLACEHOLDER_OWNER_EMAIL, subject: null }]]),
    contacts: new Map([['ops@example.org', 'c-ops']]),
    takenSlugs: [],
    released: [],
    sql: [],
    ...over,
  };
}

const config = (over: Partial<RootConfig> = {}): RootConfig => ({
  nfSlug: 'blue-dots',
  nfName: 'Blue Dots Foundation',
  nfLegalName: 'Blue Dots Foundation',
  nfOwnerEmail: 'ops@example.org',
  ...over,
});

describe('rootConfigFrom', () => {
  it('takes the legal name over the name, the first admin email, and lowercases emails', () => {
    expect(
      rootConfigFrom(
        { urlSlug: 'blue-dots', name: 'Blue Dots', legalName: 'Blue Dots Foundation' },
        ['Ops@Example.org', 'second@example.org'],
      ),
    ).toEqual({
      nfSlug: 'blue-dots',
      nfName: 'Blue Dots Foundation',
      nfLegalName: 'Blue Dots Foundation',
      nfOwnerEmail: 'ops@example.org',
    });
  });

  it('keeps everything when nothing is configured', () => {
    expect(rootConfigFrom(null, [])).toEqual({
      nfSlug: null,
      nfName: null,
      nfLegalName: null,
      nfOwnerEmail: null,
    });
  });

  it('falls back to the name when there is no legal name', () => {
    expect(rootConfigFrom({ name: 'Net' }, []).nfName).toBe('Net');
  });
});

describe('provisionRootIdp', () => {
  const org = (over: Partial<RootOrgState>): RootOrgState => ({
    id: 'org-1',
    slug: 'network',
    name: 'Network',
    kcGroupId: null,
    ownerUserId: 'u-1',
    ownerEmail: 'ops@example.org',
    ownerSubject: null,
    ...over,
  });

  function recorder(conflict = false, pendingGroup: string | null = null) {
    const groups = new Map<string, string>();
    const subjects = new Map<string, string>();
    const removedGroups: string[] = [];
    const r: RootIdpRecorder = {
      async setGroupId(orgId, groupId) {
        groups.set(orgId, groupId);
      },
      async linkSubject(userId, subject) {
        if (conflict) return false;
        subjects.set(userId, subject);
        return true;
      },
      async pendingDefaultGroup() {
        return removedGroups.length > 0 ? null : pendingGroup;
      },
      async markDefaultGroupRemoved(groupId) {
        removedGroups.push(groupId);
      },
    };
    return { r, groups, subjects, removedGroups };
  }

  it('deletes the removed Default org group once and records it', async () => {
    const idp = new IdpAdminFake();
    const g = await idp.createGroup('org-default-0123abcd', { org_id: 'gone' });
    if (!g.ok) throw new Error('seed');
    const { r, removedGroups } = recorder(false, g.value.id);
    const report = await provisionRootIdp(idp, { root: org({}) }, r);
    expect(report.failures).toBe(0);
    expect(idp.getGroup(g.value.id)).toBeUndefined();
    expect(removedGroups).toEqual([g.value.id]);
    const del = vi.spyOn(idp, 'deleteGroup');
    await provisionRootIdp(idp, { root: org({}) }, r);
    expect(del).not.toHaveBeenCalled();
  });

  it('keeps the removed Default org group pending when deleting it fails', async () => {
    const idp = new IdpAdminFake();
    const { r, removedGroups } = recorder(false, 'g-default');
    vi.spyOn(idp, 'deleteGroup').mockResolvedValueOnce({
      ok: false,
      error: { code: 'IDP_UNAVAILABLE', message: 'down' },
    });
    const report = await provisionRootIdp(idp, { root: org({}) }, r);
    expect(report.failures).toBeGreaterThan(0);
    expect(removedGroups).toEqual([]);
  });

  it('does not touch groups when no Default org group is pending', async () => {
    const idp = new IdpAdminFake();
    const del = vi.spyOn(idp, 'deleteGroup');
    const { r } = recorder();
    await provisionRootIdp(idp, { root: org({}) }, r);
    expect(del).not.toHaveBeenCalled();
  });

  it('counts a failed read of the pending group as a failure and carries on', async () => {
    const idp = new IdpAdminFake();
    const { r } = recorder();
    r.pendingDefaultGroup = () => Promise.reject(new TypeError('db down'));
    const warn = vi.spyOn(logger, 'warn');
    const report = await provisionRootIdp(idp, { root: org({}) }, r);
    expect(report.failures).toBe(1);
    expect(report.groupsCreated).toBe(1);
    // The error's type is logged, never its message.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        step: 'pendingDefaultGroup',
        error: 'record failed',
        error_type: 'TypeError',
      }),
      expect.any(String),
    );
    expect(JSON.stringify(warn.mock.calls)).not.toContain('db down');
  });

  it('logs the SQLSTATE and error type when recording the removed group fails', async () => {
    const idp = new IdpAdminFake();
    const { r } = recorder(false, 'g-default');
    r.markDefaultGroupRemoved = () =>
      Promise.reject(Object.assign(new Error('insert failed'), { code: '57014' }));
    const warn = vi.spyOn(logger, 'warn');
    const report = await provisionRootIdp(idp, { root: org({}) }, r);
    expect(report.failures).toBe(1);
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({
        step: 'markDefaultGroupRemoved',
        error: 'database error 57014',
        error_type: 'Error',
      }),
      expect.any(String),
    );
  });

  it('creates a group per org and a disabled user per configured owner', async () => {
    const idp = new IdpAdminFake();
    const { r, groups, subjects } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          name: 'Network Team',
          ownerUserId: 'u-2',
          ownerEmail: 'team@example.org',
        }),
      },
      r,
    );
    expect(report).toEqual({
      groupsCreated: 2,
      groupsAdopted: 0,
      usersCreated: 2,
      usersReused: 0,
      ownersRemoved: 0,
      ownersGranted: 2,
      ownersRevoked: 0,
      failures: 0,
    });
    expect(idp.getGroup(groups.get('org-1')!)?.name).toBe('org-network-org-1');
    // Phase 5: the configured owner can sign in, and is marked as created here.
    const owner = await idp.findById(subjects.get('u-1')!);
    expect(owner.ok && owner.value?.enabled).toBe(true);
    expect(owner.ok && owner.value?.attributes?.['created_by']).toEqual(['aggregator-owner']);
    expect(idp.rolesOf(subjects.get('u-1')!)).toContain('org_owner');
    expect(idp.groupsOf(subjects.get('u-2')!)).toEqual([groups.get('org-2')]);
  });

  it('mirrors the network admin org with the root owner in its group', async () => {
    const idp = new IdpAdminFake();
    const { r, groups, subjects } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({ id: 'org-3', slug: 'network-admin', name: 'Network Team' }),
      },
      r,
    );
    expect(report.failures).toBe(0);
    expect(report.groupsCreated).toBe(2);
    expect(idp.getGroup(groups.get('org-3')!)?.name).toBe('org-network-admin-org-3');
    // One owner for both orgs: one IdP user, in both groups.
    expect(report.usersCreated).toBe(1);
    expect(idp.groupsOf(subjects.get('u-1')!)).toEqual(
      expect.arrayContaining([groups.get('org-1'), groups.get('org-3')]),
    );
  });

  it('reuses an existing user untouched and skips work already done', async () => {
    const idp = new IdpAdminFake();
    const existing = await idp.createUser({ email: 'ops@example.org', enabled: true });
    if (!existing.ok) throw new Error('seed');
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g-x',
          ownerSubject: 'sub-x',
        }),
      },
      r,
    );
    expect(report.usersReused).toBe(1);
    expect(report.usersCreated).toBe(0);
    const still = await idp.findById(existing.value.id);
    expect(still.ok && still.value?.enabled).toBe(true);
  });

  it('never mirrors the placeholder owner', async () => {
    const idp = new IdpAdminFake();
    const { r, subjects } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({ ownerEmail: PLACEHOLDER_OWNER_EMAIL }),
        networkAdminOrg: org({
          id: 'o2',
          slug: 'network-admin',
          ownerEmail: PLACEHOLDER_OWNER_EMAIL,
        }),
      },
      r,
    );
    expect(report.usersCreated + report.usersReused).toBe(0);
    expect(subjects.size).toBe(0);
  });

  it('counts failures and carries on (retried next boot)', async () => {
    const idp = new IdpAdminFake();
    idp.failOnce({ code: 'IDP_UNAVAILABLE', message: 'down' });
    const { r } = recorder(true);
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({
          id: 'o2',
          slug: 'network-admin',
          kcGroupId: 'g',
          ownerSubject: 's',
        }),
      },
      r,
    );
    // The root's group create fails, its owner link conflicts, and the home
    // org owner's subject is unknown to the IdP: enabling it, granting the role
    // and adding it to the group all fail.
    expect(report.failures).toBe(5);
  });

  it("adopts the org's own group after a 409, never another org's", async () => {
    const idp = new IdpAdminFake();
    // An earlier attempt created the root's group but its id was never stored.
    await idp.createGroup('org-network-org-1', { org_id: 'org-1' });
    // A group with the home org's name already names another org.
    await idp.createGroup('org-network-admin-org-2', { org_id: 'someone-else' });
    const { r, groups } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({ ownerEmail: PLACEHOLDER_OWNER_EMAIL }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          ownerEmail: PLACEHOLDER_OWNER_EMAIL,
        }),
      },
      r,
    );
    expect(report.groupsAdopted).toBe(1);
    expect(groups.get('org-1')).toBeDefined();
    expect(groups.has('org-2')).toBe(false);
    expect(report.failures).toBe(1);
  });

  it('removes a replaced owner from the group, keeping its IdP user', async () => {
    const idp = new IdpAdminFake();
    const old = await idp.createUser({ email: 'old@example.org', enabled: true });
    const g = await idp.createGroup('org-network', { org_id: 'org-1' });
    if (!old.ok || !g.ok) throw new Error('seed');
    await idp.addUserToGroup(old.value.id, g.value.id);
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({ kcGroupId: g.value.id }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g2',
          ownerSubject: 's',
        }),
        replacedOwners: [{ orgId: 'org-1', subject: old.value.id, released: false }],
      },
      r,
    );
    expect(report.ownersRemoved).toBe(1);
    expect(idp.groupsOf(old.value.id)).toEqual([]);
    const still = await idp.findById(old.value.id);
    expect(still.ok && still.value).not.toBeNull();
  });

  it('revokes a released owner: role, sessions, and disables only a user created here', async () => {
    const idp = new IdpAdminFake();
    const ours = await idp.createUser({
      email: 'old@example.org',
      enabled: true,
      attributes: { created_by: 'aggregator-owner' },
    });
    const shared = await idp.createUser({ email: 'shared@example.org', enabled: true });
    if (!ours.ok || !shared.ok) throw new Error('seed');
    await idp.assignRealmRole(ours.value.id, 'org_owner');
    await idp.assignRealmRole(shared.value.id, 'org_owner');
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({ kcGroupId: 'g1', ownerSubject: 's-new' }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g2',
          ownerSubject: 's-new',
        }),
        replacedOwners: [
          { orgId: 'org-1', subject: ours.value.id, released: true },
          { orgId: 'org-2', subject: shared.value.id, released: true },
        ],
      },
      r,
    );
    expect(report.ownersRevoked).toBe(2);
    expect(idp.rolesOf(ours.value.id)).not.toContain('org_owner');
    expect(idp.rolesOf(shared.value.id)).not.toContain('org_owner');
    expect(idp.logouts.get(ours.value.id)).toBe(1);
    const a = await idp.findById(ours.value.id);
    const b = await idp.findById(shared.value.id);
    expect(a.ok && a.value?.enabled).toBe(false);
    expect(b.ok && b.value?.enabled).toBe(true);
  });

  it('never disables a released owner holding another realm role', async () => {
    const idp = new IdpAdminFake();
    const shared = await idp.createUser({
      email: 'old@example.org',
      enabled: true,
      attributes: { created_by: 'aggregator-owner' },
    });
    if (!shared.ok) throw new Error('seed');
    await idp.assignRealmRole(shared.value.id, 'org_owner');
    await idp.assignRealmRole(shared.value.id, 'signals_admin');
    const { r } = recorder();
    await provisionRootIdp(
      idp,
      {
        root: org({ kcGroupId: 'g1', ownerSubject: 's-new' }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g2',
          ownerSubject: 's-new',
        }),
        replacedOwners: [{ orgId: 'org-1', subject: shared.value.id, released: true }],
      },
      r,
    );
    const u = await idp.findById(shared.value.id);
    expect(u.ok && u.value?.enabled).toBe(true);
    expect(idp.rolesOf(shared.value.id)).toEqual(['signals_admin']);
  });

  it('never revokes the login a new owner resolves to (the same person, a new address)', async () => {
    const idp = new IdpAdminFake();
    const person = await idp.createUser({ email: 'ops@example.org', enabled: true });
    if (!person.ok) throw new Error('seed');
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        // The new owner has no recorded subject yet; findByEmail reuses `person`.
        root: org({ kcGroupId: 'g1', ownerSubject: null }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g2',
          ownerSubject: null,
        }),
        replacedOwners: [{ orgId: 'org-1', subject: person.value.id, released: true }],
      },
      r,
    );
    expect(report.ownersRevoked).toBe(0);
    expect(idp.rolesOf(person.value.id)).toContain('org_owner');
  });

  it('keeps the role of a replaced owner who still owns an org', async () => {
    const idp = new IdpAdminFake();
    const kept = await idp.createUser({ email: 'kept@example.org', enabled: true });
    if (!kept.ok) throw new Error('seed');
    await idp.assignRealmRole(kept.value.id, 'org_owner');
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({ kcGroupId: 'g1', ownerSubject: 's-new' }),
        networkAdminOrg: org({
          id: 'org-2',
          slug: 'network-admin',
          kcGroupId: 'g2',
          ownerSubject: kept.value.id,
        }),
        replacedOwners: [{ orgId: 'org-1', subject: kept.value.id, released: false }],
      },
      r,
    );
    expect(report.ownersRevoked).toBe(0);
    expect(idp.rolesOf(kept.value.id)).toContain('org_owner');
  });

  it("links an existing IdP user to the owner's admin account", async () => {
    const idp = new IdpAdminFake();
    await idp.createUser({ email: 'ops@example.org', enabled: true });
    const { r, subjects } = recorder();
    const report = await provisionRootIdp(
      idp,
      { root: org({}), networkAdminOrg: org({ id: 'org-2', slug: 'network-admin' }) },
      r,
    );
    expect(subjects.get('u-1')).toBeDefined();
    expect(report.usersReused).toBeGreaterThan(0);
  });

  it('refuses an existing IdP user that is a coordinator login', async () => {
    const idp = new IdpAdminFake();
    const coord = await idp.createUser({
      email: 'ops@example.org',
      enabled: false,
      attributes: { [KC_ATTR.USER_ID]: 'agg-1', [KC_ATTR.DECISION_MADE]: 'approved' },
    });
    if (!coord.ok) throw new Error('seed');
    const warn = vi.spyOn(logger, 'warn');
    const enable = vi.spyOn(idp, 'enableUser');
    const { r, subjects } = recorder();
    const report = await provisionRootIdp(
      idp,
      { root: org({}), networkAdminOrg: org({ id: 'org-2', slug: 'network-admin' }) },
      r,
    );
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'owner_is_coordinator_login' }),
      expect.any(String),
    );
    expect(subjects.size).toBe(0);
    expect(enable).not.toHaveBeenCalledWith(coord.value.id);
    expect(idp.rolesOf(coord.value.id)).not.toContain(OWNER_REALM_ROLE);
    expect(idp.groupsOf(coord.value.id)).toEqual([]);
    expect(report.ownersGranted).toBe(0);
  });

  it('counts a failed disable while revoking a released owner this app created', async () => {
    const idp = new IdpAdminFake();
    const old = await idp.createUser({
      email: 'released@example.org',
      enabled: true,
      attributes: { [KC_ATTR.CREATED_BY]: OWNER_CREATED_BY },
    });
    if (!old.ok) throw new Error('seed');
    await idp.assignRealmRole(old.value.id, 'org_owner');
    // Its account was released: the reconcile must disable the login it created,
    // but Keycloak rejects the disable — it is counted and retried next boot.
    idp.disableUser = async () => ({ ok: false, error: { code: 'IDP_UNAVAILABLE', message: 'x' } });
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({ id: 'org-2', slug: 'network-admin', ownerSubject: 'sub-x' }),
        replacedOwners: [{ orgId: 'org-1', subject: old.value.id, released: true }],
      },
      r,
    );
    expect(report.failures).toBeGreaterThan(0);
    expect(idp.rolesOf(old.value.id)).not.toContain('org_owner');
  });

  it('revokes a released owner not created by this app without disabling it', async () => {
    const idp = new IdpAdminFake();
    const old = await idp.createUser({ email: 'reused@example.org', enabled: true });
    if (!old.ok) throw new Error('seed');
    await idp.assignRealmRole(old.value.id, 'org_owner');
    const { r } = recorder();
    const report = await provisionRootIdp(
      idp,
      {
        root: org({}),
        networkAdminOrg: org({ id: 'org-2', slug: 'network-admin', ownerSubject: 'sub-x' }),
        replacedOwners: [{ orgId: 'org-1', subject: old.value.id, released: true }],
      },
      r,
    );
    expect(report.ownersRevoked).toBeGreaterThan(0);
    const still = await idp.findById(old.value.id);
    // A reused login (not created by us) keeps its enabled flag.
    expect(still.ok && still.value?.enabled).toBe(true);
  });
});

describe('reconcileRootOrganisations', () => {
  beforeEach(() => {
    h.state = migratedState();
  });

  it('puts the configured slug, names and owners in place and releases the placeholder', async () => {
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed).toEqual({ slug: true, name: true, rootOwner: true });
    expect(state?.root).toMatchObject({
      slug: 'blue-dots',
      name: 'Blue Dots Foundation',
      ownerEmail: 'ops@example.org',
      ownerUserId: 'admin-c-ops',
    });
    expect(h.state!.orgs[0]!.legalName).toBe('Blue Dots Foundation');
    expect(h.state!.released).toEqual(['u-ph']);
    // The placeholder never had an IdP user, so there is nothing to remove.
    expect(state?.replacedOwners).toEqual([]);
    expect(h.state!.sql[0]).toMatch(/pg_advisory_xact_lock/);
  });

  it('changes nothing on a second boot with the same config', async () => {
    await reconcileRootOrganisations(config());
    h.state!.sql = [];
    h.state!.released = [];
    const again = await reconcileRootOrganisations(config({ nfLegalName: null }));
    expect(again?.changed).toEqual({ slug: false, name: false, rootOwner: false });
    expect(h.state!.sql.some((s) => /UPDATE|DELETE/.test(s))).toBe(false);
  });

  it('keeps the current slug when another live org holds the configured one', async () => {
    h.state = migratedState({ takenSlugs: ['blue-dots'] });
    const warn = vi.spyOn(logger, 'warn');
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed.slug).toBe(false);
    expect(state?.root.slug).toBe('network');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'slug_taken' }),
      expect.any(String),
    );
  });

  it('reports replaced owners that had an IdP subject', async () => {
    h.state = migratedState();
    h.state.users.set('u-old', {
      email: 'old@example.org',
      subject: 's-old',
    });
    for (const o of h.state.orgs) o.owner = 'u-old';
    const state = await reconcileRootOrganisations(config());
    expect(state?.replacedOwners).toEqual([{ orgId: 'root-1', subject: 's-old', released: true }]);
    expect(h.state.released).toEqual(['u-old']);
  });

  it('refuses a root owner address that is a coordinator’s, keeping the current owner', async () => {
    h.state = migratedState();
    h.state.users.set('coord-1', {
      email: 'ops@example.org',
      subject: 's-coord',
      coordinator: true,
    });
    const warn = vi.spyOn(logger, 'warn');
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed.rootOwner).toBe(false);
    expect(state?.root.ownerEmail).toBe(PLACEHOLDER_OWNER_EMAIL);
    expect(state?.root.ownerUserId).toBe('u-ph');
    expect(state?.replacedOwners).toEqual([]);
    expect(h.state.released).toEqual([]);
    expect(h.state.users.get('coord-1')?.subject).toBe('s-coord');
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ org: 'root', reason: 'owner_is_coordinator' }),
      expect.any(String),
    );
  });

  it('keeps the owners when no admin email is configured', async () => {
    const state = await reconcileRootOrganisations(config({ nfOwnerEmail: null }));
    expect(state?.changed.rootOwner).toBe(false);
    expect(state?.root.ownerEmail).toBe(PLACEHOLDER_OWNER_EMAIL);
  });

  it('returns null on a database that predates 0028', async () => {
    h.state = migratedState({ hasTable: false });
    await expect(reconcileRootOrganisations(config())).resolves.toBeNull();
  });

  it('hands the network admin org to the root owner and releases the placeholder', async () => {
    h.state = migratedState();
    h.state.orgs.push({
      id: 'nao-1',
      type: 'aggregator',
      slug: 'network-admin',
      name: 'Network Admin Organisation',
      legalName: null,
      kcGroupId: null,
      owner: 'u-ph',
    });
    const state = await reconcileRootOrganisations(config());
    const nao = h.state.orgs.find((o) => o.slug === 'network-admin');
    expect(nao?.owner).toBe(state?.root.ownerUserId);
    // The placeholder owned only the root and the network admin org: released.
    expect(h.state.released).toContain('u-ph');
    expect(h.state.orgs.some((o) => o.owner === 'u-ph')).toBe(false);
    // A second boot changes nothing.
    h.state.sql = [];
    await reconcileRootOrganisations(config({ nfLegalName: null }));
    expect(h.state.sql.some((q) => /UPDATE|DELETE/.test(q))).toBe(false);
  });

  it('reports the network admin org among replaced owners, and is null when not seeded', async () => {
    h.state = migratedState();
    h.state.users.set('u-old', { email: 'old@example.org', subject: 's-old' });
    h.state.orgs.push({
      id: 'nao-1',
      type: 'aggregator',
      slug: 'network-admin',
      name: 'Network Admin Organisation',
      legalName: null,
      kcGroupId: null,
      owner: 'u-old',
    });
    for (const o of h.state.orgs) o.owner = 'u-old';
    const state = await reconcileRootOrganisations(config());
    expect(state?.replacedOwners).toContainEqual({
      orgId: 'nao-1',
      subject: 's-old',
      released: true,
    });

    h.state = migratedState();
    const none = await reconcileRootOrganisations(config());
    expect(none?.networkAdminOrg).toBeNull();
  });

  it("deactivates the former owner's coordinator account in the home org at handover", async () => {
    h.state = migratedState({
      coordinators: [
        { id: 'coord-old', sameContactAs: 'u-old', orgId: 'nao-1', status: 'active' },
        { id: 'coord-other', sameContactAs: 'u-x', orgId: 'nao-1', status: 'active' },
      ],
    });
    h.state.users.set('u-old', { email: 'old@example.org', subject: 's-old' });
    for (const o of h.state.orgs) o.owner = 'u-old';
    h.state.orgs.push({
      id: 'nao-1',
      type: 'aggregator',
      slug: 'network-admin',
      name: 'Network Team',
      legalName: null,
      kcGroupId: null,
      owner: 'u-old',
    });
    const state = await reconcileRootOrganisations(config());
    expect(state?.deactivatedCoordinators).toEqual(['coord-old']);
    expect(h.state.coordinators?.map((c) => c.status)).toEqual(['inactive', 'active']);
    expect(h.state.orgs.find((o) => o.id === 'nao-1')?.owner).toBe(state?.root.ownerUserId);
    // Nothing to hand over on the next boot.
    const again = await reconcileRootOrganisations(config());
    expect(again?.deactivatedCoordinators).toEqual([]);
  });

  it('accepts a root owner whose only coordinator account is an inactive one in the home org (a former network admin)', async () => {
    h.state = migratedState({
      users: new Map([
        ['u-ph', { email: PLACEHOLDER_OWNER_EMAIL, subject: null }],
        [
          'u-coord',
          {
            email: 'ops@example.org',
            subject: null,
            coordinator: true,
            inHomeOrg: true,
            inactive: true,
          },
        ],
      ]),
    });
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed.rootOwner).toBe(true);
    expect(state?.root.ownerEmail).toBe('ops@example.org');
  });

  it('refuses a root owner who is an active teammate in the home org', async () => {
    h.state = migratedState({
      users: new Map([
        ['u-ph', { email: PLACEHOLDER_OWNER_EMAIL, subject: null }],
        [
          'u-coord',
          { email: 'ops@example.org', subject: null, coordinator: true, inHomeOrg: true },
        ],
      ]),
    });
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed.rootOwner).toBe(false);
    expect(state?.root.ownerEmail).toBe(PLACEHOLDER_OWNER_EMAIL);
  });

  it('keeps the network admin org with the current root owner when the configured one is refused', async () => {
    h.state = migratedState({
      users: new Map([
        ['u-ph', { email: PLACEHOLDER_OWNER_EMAIL, subject: null }],
        ['u-coord', { email: 'ops@example.org', subject: null, coordinator: true }],
      ]),
    });
    h.state.orgs.push({
      id: 'nao-1',
      type: 'aggregator',
      slug: 'network-admin',
      name: 'Network Admin Organisation',
      legalName: null,
      kcGroupId: null,
      owner: 'u-ph',
    });
    const state = await reconcileRootOrganisations(config());
    expect(state?.changed.rootOwner).toBe(false);
    expect(h.state.orgs.find((o) => o.slug === 'network-admin')?.owner).toBe('u-ph');
  });

  it('reconciles the root and never reads or writes an org with the slug default', async () => {
    const state = await reconcileRootOrganisations(config());
    expect(state?.root.ownerEmail).toBe('ops@example.org');
    expect(h.state!.sql.some((q) => /'default'/.test(q))).toBe(false);
  });
});

describe('ensureRootOrganisation', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('returns the reconciled state', async () => {
    h.state = migratedState();
    const info = vi.spyOn(logger, 'info');
    const state = await ensureRootOrganisation(config());
    expect(state?.root.slug).toBe('blue-dots');
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'success', slug: true, replaced_owners: 0 }),
    );
  });

  it("clears the Signals org of the former owner's login at handover", async () => {
    clearLoginOrgOf.mockClear();
    h.state = migratedState({
      coordinators: [{ id: 'coord-old', sameContactAs: 'u-old', orgId: 'nao-1', status: 'active' }],
    });
    h.state.users.set('u-old', { email: 'old@example.org', subject: 's-old' });
    for (const o of h.state.orgs) o.owner = 'u-old';
    h.state.orgs.push({
      id: 'nao-1',
      type: 'aggregator',
      slug: 'network-admin',
      name: 'Network Team',
      legalName: null,
      kcGroupId: null,
      owner: 'u-old',
    });
    await ensureRootOrganisation(config());
    expect(clearLoginOrgOf).toHaveBeenCalledWith(['coord-old']);
  });

  it('clears no login when nothing was handed over', async () => {
    clearLoginOrgOf.mockClear();
    h.state = migratedState();
    await ensureRootOrganisation(config());
    expect(clearLoginOrgOf).not.toHaveBeenCalled();
  });

  it('skips when there is no root', async () => {
    h.state = migratedState({ hasTable: false });
    await expect(ensureRootOrganisation(config())).resolves.toBeNull();
  });

  it('warns when ADMIN_EMAILS is empty', async () => {
    h.state = migratedState();
    const warn = vi.spyOn(logger, 'warn');
    await ensureRootOrganisation(config({ nfOwnerEmail: null }));
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ reason: 'no_admin_email' }),
      expect.any(String),
    );
  });

  it('logs only the SQLSTATE on failure and never throws', async () => {
    h.state = migratedState({
      failWith: Object.assign(new Error('select … ops@example.org'), { code: '40P01' }),
    });
    const error = vi.spyOn(logger, 'error');
    await expect(ensureRootOrganisation(config())).resolves.toBeNull();
    const logged = JSON.stringify(error.mock.calls[0]?.[0]);
    expect(logged).toContain('database error 40P01');
    expect(logged).not.toContain('ops@example.org');
  });

  it('logs a generic message for a non-database failure', async () => {
    h.state = migratedState({ failWith: new Error('boom') });
    const error = vi.spyOn(logger, 'error');
    await ensureRootOrganisation(config());
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ error: 'reconcile failed' }));
  });
});

describe('dbRootIdpRecorder', () => {
  beforeEach(() => {
    h.state = migratedState();
  });

  it('records a group id only when none is recorded', async () => {
    await dbRootIdpRecorder.setGroupId('root-1', 'g-1');
    expect(h.state!.orgs[0]!.kcGroupId).toBe('g-1');
    expect(h.state!.sql.at(-1)).toMatch(/kc_group_id IS NULL/);
  });

  it('links the subject as an admin identity', async () => {
    await expect(dbRootIdpRecorder.linkSubject('u-1', 's-1')).resolves.toBe(true);
    expect(vi.mocked(linkIdentity)).toHaveBeenLastCalledWith(
      expect.anything(),
      'u-1',
      expect.any(String),
      's-1',
      'admin',
    );
  });

  it('reports a conflicting identity as false', async () => {
    vi.mocked(linkIdentity).mockRejectedValueOnce(new IdentityTakenError());
    await expect(dbRootIdpRecorder.linkSubject('u-1', 's-1')).resolves.toBe(false);
    vi.mocked(linkIdentity).mockRejectedValueOnce(new IdentityMismatchError());
    await expect(dbRootIdpRecorder.linkSubject('u-1', 's-1')).resolves.toBe(false);
  });

  it('rethrows any other error', async () => {
    vi.mocked(linkIdentity).mockRejectedValueOnce(new Error('down'));
    await expect(dbRootIdpRecorder.linkSubject('u-1', 's-1')).rejects.toThrow('down');
  });

  it('reads the pending Default org group from the audit log, skipping a removed one', async () => {
    await expect(dbRootIdpRecorder.pendingDefaultGroup()).resolves.toBeNull();
    const q = h.state!.sql.at(-1)!;
    expect(q).toMatch(/FROM iam_audit/);
    expect(q).toMatch(/NOT EXISTS/);
  });

  it('records the removed Default org group in the audit log', async () => {
    await dbRootIdpRecorder.markDefaultGroupRemoved('g-1');
    expect(h.state!.sql.at(-1)).toMatch(/INSERT INTO iam_audit/);
  });
});

describe('mirrorRootOrganisations', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('mirrors the reconciled orgs and records their groups', async () => {
    h.state = migratedState();
    const state = await reconcileRootOrganisations(config());
    const info = vi.spyOn(logger, 'info');
    await mirrorRootOrganisations(state!, new IdpAdminFake());
    expect(h.state.orgs.every((o) => o.kcGroupId)).toBe(true);
    expect(info).toHaveBeenCalledWith(
      expect.objectContaining({ status: 'success', groupsCreated: 1, failures: 0 }),
    );
  });

  it('reports a step failure in the summary', async () => {
    h.state = migratedState();
    const state = await reconcileRootOrganisations(config());
    const idp = new IdpAdminFake();
    idp.failOnce({ code: 'IDP_UNAVAILABLE', message: 'down' });
    const info = vi.spyOn(logger, 'info');
    await mirrorRootOrganisations(state!, idp);
    expect(info).toHaveBeenCalledWith(expect.objectContaining({ status: 'failure' }));
  });

  it('never throws when recording fails', async () => {
    h.state = migratedState();
    const state = await reconcileRootOrganisations(config());
    h.state.failWith = Object.assign(new Error('x'), { code: '57P01' });
    const error = vi.spyOn(logger, 'error');
    await expect(mirrorRootOrganisations(state!, new IdpAdminFake())).resolves.toBeUndefined();
    expect(error).toHaveBeenCalledWith(expect.objectContaining({ error: 'database error 57P01' }));
  });
});
