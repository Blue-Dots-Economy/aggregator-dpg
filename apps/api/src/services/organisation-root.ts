/**
 * Boot-time reconcile of the network-facilitator root (`@aggregator-dpg/api`).
 *
 * Migration 0028 seeds the root with placeholder values (slug `network`, name
 * `Network`, owner `network-admin@nf.invalid`). On every boot this module
 * applies the configured values:
 *
 * - root `slug` ← `brand.url_slug`; `name` ← `aggregator.legal_name` →
 *   `aggregator.name`; `legal_name` ← `aggregator.legal_name`;
 * - root owner ← the first `ADMIN_EMAILS` entry;
 * - the network admin's home org (set up from the console, slug
 *   `network-admin`): owner ← the root's owner, always. A replaced owner's
 *   coordinator account in it is deactivated: it belongs to that person's login.
 *
 * A configured owner who is a coordinator is refused: logged, and the current
 * owner kept. A login may hold one admin and one coordinator account, but the
 * root owner holds no coordinator account, except the network admin's own in
 * its home org.
 * In the IdP, an existing user that carries a `user_id` (a coordinator
 * login) is not granted owner access: logged, and nothing linked or enabled.
 *
 * Then, best-effort, it mirrors the root and the home org and their owners into the IdP (a
 * group per org, a user per owner) and gives owners sign-in access (enabled,
 * `org_owner` role, the org's group). A replaced owner leaves the group; once
 * it owns nothing it loses the role and sessions, and is disabled if this app
 * created it. Idempotent; logs counts only; never throws. Failures retry on
 * the next boot.
 */

import { sql } from 'drizzle-orm';
import { getDb } from '../db/client.js';
import { linkContact, type DbExecutor } from '../db/contact-writes.js';
import {
  IdentityMismatchError,
  IdentityTakenError,
  linkAdminAccount,
  linkIdentity,
} from '../db/account-writes.js';
import { logger } from '../logger.js';
import { pgErrorCode } from '../db/pg-error.js';
import type { IdpAdminAdapter } from './idp-admin/interface.js';
import { IDP_PROVIDER } from './idp-admin/provider.js';
import { KC_ATTR, OWNER_CREATED_BY, OWNER_REALM_ROLE } from './idp-admin/index.js';
import { getIdentityStore } from './identity-store/index.js';
import { revokeRolesOnLeave } from './authz/roles.js';
import { clearLoginOrgOf } from './auth/login-org.js';
import { requestTokenRolesSync } from './authz/token-roles.js';
import { errorType } from '@aggregator-dpg/shared-primitives/errors';
import { NETWORK_ADMIN_ORG_SLUG } from './organisation-store/interface.js';

/** The placeholder owner address 0028 seeds; never mirrored to the IdP. */
export const PLACEHOLDER_OWNER_EMAIL = 'network-admin@nf.invalid';

/** Configured values for the root (absent = keep). */
export interface RootConfig {
  nfSlug: string | null;
  nfName: string | null;
  nfLegalName: string | null;
  /** First `ADMIN_EMAILS` entry, lowercased. */
  nfOwnerEmail: string | null;
}

/** One org the IdP mirror covers. */
export interface RootOrgState {
  id: string;
  slug: string;
  name: string;
  kcGroupId: string | null;
  ownerUserId: string;
  /** The owner's email (contact), lowercased. */
  ownerEmail: string;
  /** The owner's recorded IdP subject, if any. */
  ownerSubject: string | null;
}

/** An owner replaced by the reconcile: removed from the org's group. */
export interface ReplacedOwner {
  orgId: string;
  subject: string;
  /**
   * The owner's account was released (it owns no org any more): its IdP user
   * also loses the owner role and its sessions.
   */
  released: boolean;
}

/** What the database reconcile found and changed. */
export interface RootState {
  root: RootOrgState;
  /** The network admin's home org; `null` until it is set up. */
  networkAdminOrg: RootOrgState | null;
  changed: { slug: boolean; name: boolean; rootOwner: boolean };
  /** Owners replaced in this run that had a recorded IdP subject. */
  replacedOwners: ReplacedOwner[];
  /** The former owner's coordinator accounts deactivated in the home org. */
  deactivatedCoordinators: string[];
}

/**
 * Builds the root config from the network config and environment.
 *
 * @param network - The resolved aggregator block (`url_slug`, names).
 * @param adminEmails - Parsed `ADMIN_EMAILS`.
 * @returns The config to reconcile against.
 */
export function rootConfigFrom(
  network: { urlSlug?: string | null; name?: string | null; legalName?: string | null } | null,
  adminEmails: readonly string[],
): RootConfig {
  const clean = (v: string | null | undefined) => (v?.trim() ? v.trim() : null);
  const legal = clean(network?.legalName);
  return {
    nfSlug: clean(network?.urlSlug),
    nfName: legal ?? clean(network?.name),
    nfLegalName: legal,
    nfOwnerEmail: clean(adminEmails[0])?.toLowerCase() ?? null,
  };
}

/**
 * The admin account for an owner email: reuses the person's existing contact
 * (whatever its phone), else creates a phone-less one.
 *
 * @param tx - The caller's transaction.
 * @param email - Lowercased owner email.
 * @returns The admin account's `users.id`.
 */
async function adminAccountFor(tx: DbExecutor, email: string): Promise<string> {
  const found = await tx.execute<{ id: string }>(
    sql`SELECT id FROM contact WHERE email = ${email}`,
  );
  const contactId =
    found.rows[0]?.id ?? (await linkContact(tx, { email, phone: null, name: null }));
  return linkAdminAccount(tx, contactId);
}

/**
 * Deletes an admin account that owns no org any more (the placeholder after
 * the configured owner took over); its contact is then collected by the
 * `users_contact_ad` trigger.
 *
 * @returns Whether the account was deleted.
 */
async function releaseIfUnowned(tx: DbExecutor, userId: string): Promise<boolean> {
  const gone = await tx.execute<{ id: string }>(sql`
    DELETE FROM users u
     WHERE u.id = ${userId} AND u.user_type = 'admin'
       AND NOT EXISTS (SELECT 1 FROM organisations o WHERE o.org_owner = ${userId})
    RETURNING u.id`);
  return gone.rows.length > 0;
}

/**
 * Why a configured owner address may not own the root, or null.
 *
 * - `owner_is_coordinator`: the address belongs to a coordinator. Two
 *   accounts in the network admin's home org do not count: the current network
 *   admin's own, and an inactive one (a former network admin keeps its own,
 *   deactivated). An active teammate there still counts.
 */
async function ownerConflict(
  tx: DbExecutor,
  email: string,
): Promise<'owner_is_coordinator' | null> {
  const r = await tx.execute<{ coordinator: boolean }>(sql`
    SELECT EXISTS (SELECT 1 FROM users x JOIN contact c ON c.id = x.contact_id
                     JOIN organisations h ON h.id = x.org_id
                    WHERE c.email = ${email} AND x.user_type = 'coordinator'
                      AND NOT (h.slug = ${NETWORK_ADMIN_ORG_SLUG}
                               AND (x.status = 'inactive' OR x.contact_id = (
                                 SELECT u.contact_id FROM organisations r
                                   JOIN users u ON u.id = r.org_owner
                                  WHERE r.org_type = 'network_facilitator')))) AS coordinator`);
  return r.rows[0]?.coordinator ? 'owner_is_coordinator' : null;
}

/** Logs a refused owner config (no address: the env var names it). */
function warnRefused(reason: string): void {
  logger.warn(
    { operation: 'ensureRootOrganisation', status: 'skipped', org: 'root', reason },
    'the first ADMIN_EMAILS address cannot own the network root — keeping the current owner',
  );
}

/** Which fixed org {@link readOrg} reads. */
type FixedOrg = 'root' | 'network_admin';

/**
 * Reads the root or the network admin org with its owner.
 * The network admin org is read only once set up (active); a setup still
 * pending is left to the next setup, which removes it.
 */
async function readOrg(tx: DbExecutor, where: FixedOrg): Promise<RootOrgState | null> {
  const filter = {
    root: sql`o.org_type = 'network_facilitator'`,
    network_admin: sql`o.org_type = 'aggregator' AND o.status = 'active' AND o.slug = ${NETWORK_ADMIN_ORG_SLUG}`,
  }[where];
  const rows = await tx.execute<{
    id: string;
    slug: string;
    name: string;
    kc_group_id: string | null;
    org_owner: string;
    email: string;
    subject: string | null;
  }>(sql`
    SELECT o.id, o.slug, o.name, o.kc_group_id, o.org_owner, c.email, i.subject
      FROM organisations o
      JOIN users u ON u.id = o.org_owner
      JOIN contact c ON c.id = u.contact_id
      LEFT JOIN user_identities i ON i.user_id = u.id AND i.provider = ${IDP_PROVIDER}
     WHERE ${filter}
     LIMIT 1`);
  const r = rows.rows[0];
  return r
    ? {
        id: r.id,
        slug: r.slug,
        name: r.name,
        kcGroupId: r.kc_group_id,
        ownerUserId: r.org_owner,
        ownerEmail: r.email,
        ownerSubject: r.subject,
      }
    : null;
}

/**
 * Hands the network admin's home org to the root's owner when another
 * account owns it (a former root owner), and deactivates the former owner's
 * coordinator account there: it belongs to that person's login, and the new
 * owner adds its own from the console.
 *
 * @param tx - The caller's transaction.
 * @param nao - The home org, or `null` when it is not set up.
 * @param rootOwner - The root owner's admin account.
 * @returns Whether the owner changed, and the coordinator accounts deactivated.
 */
async function followRootOwner(
  tx: DbExecutor,
  nao: RootOrgState | null,
  rootOwner: string,
): Promise<{ changed: boolean; deactivated: string[] }> {
  if (!nao || nao.ownerUserId === rootOwner) return { changed: false, deactivated: [] };
  await tx.execute(sql`UPDATE organisations SET org_owner = ${rootOwner} WHERE id = ${nao.id}`);
  const gone = await tx.execute<{ id: string }>(sql`
    UPDATE users c SET status = 'inactive', updated_by = 'system'
      FROM users o
     WHERE o.id = ${nao.ownerUserId}
       AND c.contact_id = o.contact_id
       AND c.user_type = 'coordinator'
       AND c.org_id = ${nao.id}
       AND c.status <> 'inactive'
    RETURNING c.id`);
  const deactivated = gone.rows.map((r) => r.id);
  logger.info(
    {
      operation: 'ensureRootOrganisation',
      status: 'success',
      org: 'network_admin',
      deactivated_count: deactivated.length,
    },
    'network admin home org handed to the root owner',
  );
  return { changed: true, deactivated };
}

/**
 * Releases the home org's former owner once it owns no org, unless it still
 * owns the root (the root's own release covers that case).
 *
 * @param tx - The caller's transaction.
 * @param nao - The home org as read before the handover, or `null`.
 * @param changed - Whether the handover moved the home org.
 * @param root - The root as read before the handover.
 * @returns The released account id, or `null`.
 */
async function releaseFormerTeamOwner(
  tx: DbExecutor,
  nao: RootOrgState | null,
  changed: boolean,
  root: RootOrgState,
): Promise<string | null> {
  if (!changed || !nao || nao.ownerUserId === root.ownerUserId) return null;
  return (await releaseIfUnowned(tx, nao.ownerUserId)) ? nao.ownerUserId : null;
}

/** What {@link reconcileRootOrganisations} changed. */
type Changed = RootState['changed'];

/**
 * Applies the configured slug (only when no live org holds it), name and
 * legal name to the root.
 */
async function applyRootConfig(
  tx: DbExecutor,
  cfg: RootConfig,
  root: RootOrgState,
  changed: Changed,
): Promise<void> {
  if (cfg.nfSlug && cfg.nfSlug !== root.slug) {
    const taken = await tx.execute(sql`
      SELECT 1 FROM organisations
       WHERE slug = ${cfg.nfSlug} AND id <> ${root.id} AND status IN ('pending','active')`);
    if (taken.rows.length === 0) {
      await tx.execute(sql`UPDATE organisations SET slug = ${cfg.nfSlug} WHERE id = ${root.id}`);
      changed.slug = true;
    } else {
      logger.warn(
        { operation: 'ensureRootOrganisation', status: 'skipped', reason: 'slug_taken' },
        'configured network slug is held by another org — keeping the current one',
      );
    }
  }
  if (cfg.nfName && cfg.nfName !== root.name) {
    await tx.execute(sql`UPDATE organisations SET name = ${cfg.nfName} WHERE id = ${root.id}`);
    changed.name = true;
  }
  if (cfg.nfLegalName) {
    await tx.execute(sql`
      UPDATE organisations SET legal_name = ${cfg.nfLegalName}
       WHERE id = ${root.id} AND legal_name IS DISTINCT FROM ${cfg.nfLegalName}`);
  }
}

/**
 * Hands the root to its configured owner and the network admin org to the
 * root's owner, releasing an owner account left with no org.
 *
 * @returns Replaced owners that had an IdP subject, read before their accounts
 *   are released, and the coordinator accounts deactivated in the home org.
 */
async function applyOwners(
  tx: DbExecutor,
  cfg: RootConfig,
  root: RootOrgState,
  nao: RootOrgState | null,
  changed: Changed,
): Promise<{ replaced: ReplacedOwner[]; deactivated: string[] }> {
  let rootOwner = root.ownerUserId;
  if (cfg.nfOwnerEmail && cfg.nfOwnerEmail !== root.ownerEmail) {
    const refused = await ownerConflict(tx, cfg.nfOwnerEmail);
    if (refused) {
      warnRefused(refused);
    } else {
      rootOwner = await adminAccountFor(tx, cfg.nfOwnerEmail);
      if (rootOwner !== root.ownerUserId) {
        await tx.execute(
          sql`UPDATE organisations SET org_owner = ${rootOwner} WHERE id = ${root.id}`,
        );
        changed.rootOwner = true;
      }
    }
  }
  const handover = await followRootOwner(tx, nao, rootOwner);
  const naoChanged = handover.changed;
  const released = new Set<string>();
  const formerTeamOwner = await releaseFormerTeamOwner(tx, nao, naoChanged, root);
  if (formerTeamOwner) released.add(formerTeamOwner);
  if (changed.rootOwner && (await releaseIfUnowned(tx, root.ownerUserId))) {
    released.add(root.ownerUserId);
  }
  const replaced = (org: RootOrgState | null, didChange: boolean): ReplacedOwner[] =>
    didChange && org?.ownerSubject
      ? [{ orgId: org.id, subject: org.ownerSubject, released: released.has(org.ownerUserId) }]
      : [];
  return {
    replaced: [...replaced(root, changed.rootOwner), ...replaced(nao, naoChanged)],
    deactivated: handover.deactivated,
  };
}

/**
 * Reconciles the root and the home org with config in one transaction.
 *
 * @param cfg - The configured values.
 * @param db - Executor (defaults to the pool).
 * @returns The resulting state, or `null` when the database predates 0028.
 */
export async function reconcileRootOrganisations(
  cfg: RootConfig,
  db: ReturnType<typeof getDb> = getDb(),
): Promise<RootState | null> {
  return db.transaction(async (tx) => {
    await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:ensure-root'))`);
    const reg = await tx.execute<{ t: string | null }>(
      sql`SELECT to_regclass('public.organisations')::text AS t`,
    );
    if (!reg.rows[0]?.t) return null;
    const root = await readOrg(tx, 'root');
    if (!root) return null;
    const nao = await readOrg(tx, 'network_admin');
    const changed = { slug: false, name: false, rootOwner: false };
    await applyRootConfig(tx, cfg, root, changed);
    const { replaced: replacedOwners, deactivated } = await applyOwners(
      tx,
      cfg,
      root,
      nao,
      changed,
    );

    const nextRoot = await readOrg(tx, 'root');
    if (!nextRoot) return null;
    return {
      root: nextRoot,
      networkAdminOrg: await readOrg(tx, 'network_admin'),
      changed,
      replacedOwners,
      deactivatedCoordinators: deactivated,
    };
  });
}

/** Writes the IdP mirror results back to the database. */
export interface RootIdpRecorder {
  setGroupId(orgId: string, groupId: string): Promise<void>;
  /** Records the owner's IdP subject; resolves `false` when it conflicts. */
  linkSubject(userId: string, subject: string): Promise<boolean>;
  /**
   * The IdP group id of the removed Default org while its group is not yet
   * deleted, else `null`.
   */
  pendingDefaultGroup(): Promise<string | null>;
  /** Records that the removed Default org's group is deleted. */
  markDefaultGroupRemoved(groupId: string): Promise<void>;
}

/** `iam_audit` event written by migration 0041; its details hold `kc_group_id`. */
export const DEFAULT_ORG_REMOVED_EVENT = 'default_org_removed';

/** `iam_audit` event written once the removed Default org's group is deleted. */
export const DEFAULT_ORG_GROUP_REMOVED_EVENT = 'default_org_group_removed';

/** Counts of what the IdP mirror did. */
export interface RootIdpReport {
  groupsCreated: number;
  /** Groups found by name from an earlier attempt and adopted. */
  groupsAdopted: number;
  usersCreated: number;
  usersReused: number;
  /** Replaced owners removed from their org's group. */
  ownersRemoved: number;
  /** Configured owners given sign-in access (enabled, role, group). */
  ownersGranted: number;
  /** Released owners whose role and sessions were revoked. */
  ownersRevoked: number;
  failures: number;
}

/** Characters of the org id in {@link fixedOrgGroupName}: enough to keep instances apart. */
const GROUP_ID_PREFIX_LENGTH = 8;

/**
 * The Keycloak group name of a fixed org (the root, the network admin's home
 * org): `org-<slug>-<first 8 of the org id>`, because
 * these slugs are the same on every instance sharing a realm.
 *
 * @param org - The org's slug and id.
 * @returns The group name.
 */
export function fixedOrgGroupName(org: { slug: string; id: string }): string {
  return `org-${org.slug}-${org.id.slice(0, GROUP_ID_PREFIX_LENGTH)}`;
}

/**
 * Creates the org's group, or adopts an existing one on a 409 when its
 * `org_id` attribute names this org. The name is {@link fixedOrgGroupName}.
 *
 * @returns The group id, or `null` (counted as a failure, retried next boot).
 */
async function ensureGroup(
  idp: IdpAdminAdapter,
  org: RootOrgState,
  report: RootIdpReport,
  fail: (step: string, code: string) => void,
): Promise<string | null> {
  const name = fixedOrgGroupName(org);
  const created = await idp.createGroup(name, { org_id: org.id, display_name: org.name });
  if (created.ok) {
    report.groupsCreated += 1;
    return created.value.id;
  }
  if (created.error.code !== 'BAD_REQUEST') {
    fail('createGroup', created.error.code);
    return null;
  }
  const found = await idp.findGroupByName(name);
  if (!found.ok) {
    fail('findGroupByName', found.error.code);
    return null;
  }
  if (found.value && (found.value.attributes['org_id'] ?? []).includes(org.id)) {
    report.groupsAdopted += 1;
    return found.value.id;
  }
  // The name belongs to another org: never take it over.
  fail('createGroup', 'group_name_taken');
  return null;
}

/** What every step of the IdP mirror shares. */
interface MirrorContext {
  idp: IdpAdminAdapter;
  recorder: RootIdpRecorder;
  report: RootIdpReport;
  /** Counts and logs a failed step; `type` is the thrown error's class, when there is one. */
  fail: (step: string, code: string, type?: string) => void;
}

/** Mirrors one org: its group, its replaced owners leaving it, and its owner. */
async function mirrorOrg(
  ctx: MirrorContext,
  org: RootOrgState,
  replacedOwners: readonly ReplacedOwner[],
): Promise<string | null> {
  let groupId = org.kcGroupId;
  if (!groupId) {
    groupId = await ensureGroup(ctx.idp, org, ctx.report, ctx.fail);
    if (groupId) await ctx.recorder.setGroupId(org.id, groupId);
  }
  if (groupId)
    await removeReplacedOwners(
      ctx,
      groupId,
      replacedOwners.filter((r) => r.orgId === org.id),
    );

  const subject = await ownerSubject(ctx, org);
  if (!subject) return null;
  // Grant sign-in access; each step soft-fails and retries next boot.
  const [enabled, role, added] = await Promise.all([
    ctx.idp.enableUser(subject),
    ctx.idp.assignRealmRole(subject, OWNER_REALM_ROLE),
    groupId ? ctx.idp.addUserToGroup(subject, groupId) : Promise.resolve(null),
  ]);
  if (!enabled.ok) ctx.fail('enableUser', enabled.error.code);
  if (!role.ok) ctx.fail('assignRealmRole', role.error.code);
  if (added && !added.ok) ctx.fail('addUserToGroup', added.error.code);
  if (enabled.ok && role.ok && (added === null || added.ok)) ctx.report.ownersGranted += 1;
  return subject;
}

/** The SQLSTATE of a database error for the log, never its message (it can carry row data). */
function dbFailure(err: unknown): string {
  const code = pgErrorCode(err);
  return code ? `database error ${code}` : 'record failed';
}

/**
 * Deletes the IdP group of the Default org that migration 0041 removed, then
 * records it, so later boots skip it. A failure is retried on the next boot.
 */
async function removeDefaultOrgGroup(ctx: MirrorContext): Promise<void> {
  let groupId: string | null;
  try {
    groupId = await ctx.recorder.pendingDefaultGroup();
  } catch (err) {
    ctx.fail('pendingDefaultGroup', dbFailure(err), errorType(err));
    return;
  }
  if (!groupId) return;
  const deleted = await ctx.idp.deleteGroup(groupId);
  if (!deleted.ok) {
    ctx.fail('deleteGroup', deleted.error.code);
    return;
  }
  try {
    await ctx.recorder.markDefaultGroupRemoved(groupId);
  } catch (err) {
    ctx.fail('markDefaultGroupRemoved', dbFailure(err), errorType(err));
    return;
  }
  logger.info(
    { operation: 'ensureRootOrganisation.idp', status: 'success', step: 'removeDefaultOrgGroup' },
    'Removed the Default org group',
  );
}

/** Roles every realm user holds; they do not mean another app uses the login. */
function isDefaultRealmRole(role: string): boolean {
  return (
    role.startsWith('default-roles-') || role === 'offline_access' || role === 'uma_authorization'
  );
}

/**
 * Ends a released owner's access: removes the owner role and every session.
 * Disables the user only if this app created it.
 */
async function revokeReleasedOwner(ctx: MirrorContext, subject: string): Promise<void> {
  const [role, logout, found] = await Promise.all([
    ctx.idp.removeRealmRole(subject, OWNER_REALM_ROLE),
    ctx.idp.logoutSessions(subject),
    ctx.idp.findById(subject),
  ]);
  if (!role.ok) ctx.fail('removeRealmRole', role.error.code);
  if (!logout.ok) ctx.fail('logoutSessions', logout.error.code);
  if (!found.ok) {
    ctx.fail('findById', found.error.code);
    return;
  }
  const ours = (found.value?.attributes?.[KC_ATTR.CREATED_BY] ?? []).includes(OWNER_CREATED_BY);
  if (ours) {
    // Skip users with other realm roles; another app relies on them.
    const roles = await ctx.idp.listRealmRoles(subject);
    if (!roles.ok) {
      ctx.fail('listRealmRoles', roles.error.code);
    } else if (roles.value.every(isDefaultRealmRole)) {
      const disabled = await ctx.idp.disableUser(subject);
      if (!disabled.ok) ctx.fail('disableUser', disabled.error.code);
    }
  }
  if (role.ok && logout.ok) ctx.report.ownersRevoked += 1;
}

/**
 * Takes owners replaced by the reconcile out of the org's group. Their IdP
 * user is never deleted: it may be a person with other roles.
 */
async function removeReplacedOwners(
  ctx: MirrorContext,
  groupId: string,
  gone: readonly ReplacedOwner[],
): Promise<void> {
  const results = await Promise.all(
    gone.map((g) => ctx.idp.removeUserFromGroup(g.subject, groupId)),
  );
  for (const removed of results) {
    if (removed.ok) ctx.report.ownersRemoved += 1;
    else ctx.fail('removeUserFromGroup', removed.error.code);
  }
  // RBAC: a replaced owner's additional roles in the org end with ownership.
  for (const g of gone) {
    const user = await getIdentityStore().userOf(IDP_PROVIDER, g.subject);
    if (user.ok && user.value) await revokeRolesOnLeave(user.value, g.orgId, 'owner_replaced');
  }
}

/**
 * The org owner's IdP subject: the recorded one, else the existing user for
 * the owner's email, else a new disabled user, linked to the owner's admin
 * account. `null` for the placeholder owner or on failure.
 */
async function ownerSubject(ctx: MirrorContext, org: RootOrgState): Promise<string | null> {
  if (org.ownerEmail === PLACEHOLDER_OWNER_EMAIL) return null;
  if (org.ownerSubject) return org.ownerSubject;
  const subject = await findOrCreateOwner(ctx, org.ownerEmail);
  if (!subject) return null;
  if (!(await ctx.recorder.linkSubject(org.ownerUserId, subject))) {
    ctx.fail('linkSubject', 'identity_conflict');
    return null;
  }
  return subject;
}

/** The existing IdP user for `email`, else a new disabled one; `null` on failure. */
async function findOrCreateOwner(ctx: MirrorContext, email: string): Promise<string | null> {
  const existing = await ctx.idp.findByEmail(email);
  if (!existing.ok) {
    ctx.fail('findByEmail', existing.error.code);
    return null;
  }
  if (existing.value) {
    const userId = existing.value.attributes?.[KC_ATTR.USER_ID] ?? [];
    if (userId.some((v) => v !== '')) {
      logger.warn(
        {
          operation: 'ensureRootOrganisation.idp',
          status: 'skipped',
          reason: 'owner_is_coordinator_login',
        },
        'the configured owner address is a coordinator login in the IdP — no owner access granted',
      );
      return null;
    }
    ctx.report.usersReused += 1;
    return existing.value.id;
  }
  const created = await ctx.idp.createUser({
    email,
    username: email,
    enabled: false,
    attributes: {
      [KC_ATTR.DECISION_MADE]: 'pending',
      [KC_ATTR.CREATED_BY]: OWNER_CREATED_BY,
    },
  });
  if (!created.ok) {
    ctx.fail('createUser', created.error.code);
    return null;
  }
  ctx.report.usersCreated += 1;
  return created.value.id;
}

/**
 * Mirrors the root and the network admin org into the IdP: a group per org and
 * a user per configured owner (existing or new). Owners get sign-in access;
 * replaced owners leave the group; released owners lose the role and
 * sessions. Never throws.
 *
 * @param idp - The IdP admin adapter.
 * @param state - The reconciled orgs.
 * @param recorder - Persists group ids and subjects.
 * @returns Counts for the boot log.
 */
export async function provisionRootIdp(
  idp: IdpAdminAdapter,
  state: Pick<RootState, 'root'> & Partial<Pick<RootState, 'replacedOwners' | 'networkAdminOrg'>>,
  recorder: RootIdpRecorder,
): Promise<RootIdpReport> {
  const report: RootIdpReport = {
    groupsCreated: 0,
    groupsAdopted: 0,
    usersCreated: 0,
    usersReused: 0,
    ownersRemoved: 0,
    ownersGranted: 0,
    ownersRevoked: 0,
    failures: 0,
  };
  const fail = (step: string, code: string, type?: string) => {
    report.failures += 1;
    logger.warn(
      {
        operation: 'ensureRootOrganisation.idp',
        status: 'failure',
        step,
        error: code,
        ...(type ? { error_type: type } : {}),
      },
      'IdP mirror step failed — retried on the next boot',
    );
  };

  const ctx: MirrorContext = { idp, recorder, report, fail };
  const replaced = state.replacedOwners ?? [];
  // Never revoke a login that a current owner resolved to.
  const nao = state.networkAdminOrg ?? null;
  const current = new Set([
    state.root.ownerSubject,
    nao?.ownerSubject ?? null,
    await mirrorOrg(ctx, state.root, replaced),
    nao ? await mirrorOrg(ctx, nao, replaced) : null,
  ]);
  const revoke = new Set(
    replaced.filter((r) => r.released && !current.has(r.subject)).map((r) => r.subject),
  );
  for (const subject of revoke) await revokeReleasedOwner(ctx, subject); // NOSONAR typescript:S9382 — sequential by design
  await removeDefaultOrgGroup(ctx);
  return report;
}

/** Database-backed {@link RootIdpRecorder}. */
export const dbRootIdpRecorder: RootIdpRecorder = {
  async setGroupId(orgId, groupId) {
    await getDb().execute(
      sql`UPDATE organisations SET kc_group_id = ${groupId} WHERE id = ${orgId} AND kc_group_id IS NULL`,
    );
  },
  async linkSubject(userId, subject) {
    try {
      await getDb().transaction((tx) => linkIdentity(tx, userId, IDP_PROVIDER, subject, 'admin'));
      return true;
    } catch (e) {
      if (e instanceof IdentityTakenError || e instanceof IdentityMismatchError) return false;
      throw e;
    }
  },
  async pendingDefaultGroup() {
    const r = await getDb().execute<{ group_id: string | null }>(
      sql`SELECT details ->> 'kc_group_id' AS group_id FROM iam_audit
           WHERE event = ${DEFAULT_ORG_REMOVED_EVENT}
             AND NOT EXISTS (SELECT 1 FROM iam_audit WHERE event = ${DEFAULT_ORG_GROUP_REMOVED_EVENT})
           ORDER BY at DESC LIMIT 1`,
    );
    return r.rows[0]?.group_id ?? null;
  },
  async markDefaultGroupRemoved(groupId) {
    await getDb().execute(
      sql`INSERT INTO iam_audit (event, details)
          VALUES (${DEFAULT_ORG_GROUP_REMOVED_EVENT}, jsonb_build_object('kc_group_id', ${groupId}::text))`,
    );
  },
};

/**
 * Runs the database reconcile at boot (awaited before the server listens).
 * Never throws: a failure is logged and the next boot retries.
 *
 * @param cfg - The configured values.
 * @returns The reconciled state for {@link mirrorRootOrganisations}, or `null`.
 */
export async function ensureRootOrganisation(cfg: RootConfig): Promise<RootState | null> {
  const start = Date.now();
  try {
    const state = await reconcileRootOrganisations(cfg);
    if (!state) {
      logger.info(
        { operation: 'ensureRootOrganisation', status: 'skipped', reason: 'no_root' },
        'no network root (database predates migration 0028)',
      );
      return null;
    }
    if (!cfg.nfOwnerEmail) {
      logger.warn(
        { operation: 'ensureRootOrganisation', status: 'skipped', reason: 'no_admin_email' },
        'ADMIN_EMAILS is empty — the network root keeps its placeholder owner',
      );
    }
    logger.info({
      operation: 'ensureRootOrganisation',
      status: 'success',
      latency_ms: Date.now() - start,
      ...state.changed,
      replaced_owners: state.replacedOwners.length,
      deactivated_coordinators: state.deactivatedCoordinators.length,
    });
    requestTokenRolesSync(state.deactivatedCoordinators, 'root_handover');
    // The former owner's login no longer acts for the home org in Signals.
    if (state.deactivatedCoordinators.length > 0) {
      await clearLoginOrgOf(state.deactivatedCoordinators);
    }
    return state;
  } catch (err) {
    logger.error({
      operation: 'ensureRootOrganisation',
      status: 'failure',
      // Never log the driver message; it includes query parameters (emails).
      error: pgErrorCode(err) ? `database error ${pgErrorCode(err)}` : 'reconcile failed',
      error_type: errorType(err),
      latency_ms: Date.now() - start,
    });
    return null;
  }
}

/**
 * Mirrors the reconciled orgs into the IdP. Runs after the server listens,
 * so a slow IdP does not delay readiness. Never throws.
 *
 * @param state - The state {@link ensureRootOrganisation} returned.
 * @param idp - The IdP admin adapter.
 */
export async function mirrorRootOrganisations(
  state: RootState,
  idp: IdpAdminAdapter,
): Promise<void> {
  const start = Date.now();
  try {
    const report = await provisionRootIdp(idp, state, dbRootIdpRecorder);
    logger.info({
      operation: 'ensureRootOrganisation.idp',
      status: report.failures > 0 ? 'failure' : 'success',
      latency_ms: Date.now() - start,
      ...report,
    });
  } catch (err) {
    logger.error({
      operation: 'ensureRootOrganisation.idp',
      status: 'failure',
      error: pgErrorCode(err) ? `database error ${pgErrorCode(err)}` : 'mirror failed',
      error_type: errorType(err),
      latency_ms: Date.now() - start,
    });
  }
}
