/**
 * Capability checks for the portal and the console (`apps/web`).
 *
 * Capabilities come from `GET /v1/user/read/me`. `null` means access control
 * is off, so nothing is hidden. Hiding is for convenience only; the API
 * authorises every request.
 *
 * @module apps/web/src/lib/capabilities
 */

/**
 * Whether the caller may use something that needs `capability`.
 *
 * @param capabilities - The caller's capabilities, or null / undefined when
 *   access control is off.
 * @param capability - The capability the feature needs.
 * @returns True when the feature should be shown.
 */
export function can(
  capabilities: readonly string[] | null | undefined,
  capability: string,
): boolean {
  return capabilities == null || capabilities.includes(capability);
}

/** The parts of `read/me` {@link canManageOrg} reads. */
interface ManageScopeSource {
  capabilities?: readonly string[] | null | undefined;
  orgs: ReadonlyArray<{
    id: string;
    org_type: string;
    is_default?: boolean | undefined;
    is_network_admin_org?: boolean | undefined;
    capabilities?: readonly string[] | null | undefined;
  }>;
}

/**
 * Whether the caller may manage an organisation's coordinators (invite,
 * decide, edit): it is one of the caller's own organisations and the caller
 * holds `org.manage` there; with access control off, owning it is enough.
 * Nobody, the network admin included, manages an organisation it does not own.
 * Mirrors the API's manage scope.
 *
 * @param me - The caller's `read/me` answer.
 * @param orgId - The organisation.
 * @returns True when the organisation should be offered.
 */
export function canManageOrg(me: ManageScopeSource, orgId: string): boolean {
  const org = me.orgs.find((o) => o.id === orgId && o.org_type === 'aggregator');
  if (!org) return false;
  return me.capabilities == null || (org.capabilities?.includes('org.manage') ?? false);
}

/**
 * Whether the caller can invite coordinators anywhere: it manages an
 * aggregator organisation that takes coordinator invites (any but the Default
 * org; the network admin org included).
 *
 * @param me - The caller's `read/me` answer.
 * @returns True when the console should offer inviting.
 */
export function canInvite(me: ManageScopeSource): boolean {
  if (me.capabilities == null) return true;
  return me.orgs.some((o) => !o.is_default && canManageOrg(me, o.id));
}

/**
 * Whether an organisation the caller owns can take organisation invites from it: the network,
 * or a non-Default aggregator organisation, where the caller holds `orgs.onboard`.
 *
 * @param me - The caller's `read/me` answer.
 * @param org - One of the caller's organisations.
 * @returns True when that organisation should be offered as the parent.
 */
export function canOnboardOrgsUnder(
  me: Pick<ManageScopeSource, 'capabilities'>,
  org: ManageScopeSource['orgs'][number],
): boolean {
  const takesInvites =
    org.org_type === 'network_facilitator' || (org.org_type === 'aggregator' && !org.is_default);
  if (!takesInvites) return false;
  return me.capabilities == null || (org.capabilities?.includes('orgs.onboard') ?? false);
}

/**
 * Whether the caller can see coordinators: an organisation's admin
 * (`org.manage`). The network admin sees only its own team, the network admin
 * org's coordinators, so it has a users page only when it manages that org.
 *
 * @param me - The caller's `read/me` answer.
 * @returns True when the console should list coordinators.
 */
export function canViewCoordinators(
  me: ManageScopeSource & { is_network_admin?: boolean | undefined },
): boolean {
  if (me.is_network_admin) return networkAdminOrgId(me) !== null;
  return can(me.capabilities, 'org.manage');
}

/**
 * Whether the caller is the network admin and has not set up its own team org yet.
 *
 * @param me - The caller's `read/me` answer.
 * @returns True when the console should offer "Set up my team".
 */
export function needsHomeOrgSetup(
  me: ManageScopeSource & { is_network_admin?: boolean | undefined },
): boolean {
  return me.is_network_admin === true && !me.orgs.some((o) => o.is_network_admin_org === true);
}

/**
 * The network admin org, when the caller owns and manages it.
 *
 * @param me - The caller's `read/me` answer.
 * @returns Its id, or `null`.
 */
export function networkAdminOrgId(me: ManageScopeSource): string | null {
  const org = me.orgs.find((o) => o.is_network_admin_org === true);
  return org && canManageOrg(me, org.id) ? org.id : null;
}

/**
 * The organisation shown as the caller's profile: the one non-Default
 * organisation an owner owns. `null` for the network admin, or an owner of several.
 *
 * @param me - The caller's `read/me` answer.
 * @returns The organisation id, or `null`.
 */
export function ownProfileOrgId(
  me: ManageScopeSource & { is_network_admin: boolean },
): string | null {
  if (me.is_network_admin) return null;
  const owned = me.orgs.filter((o) => o.org_type === 'aggregator' && !o.is_default);
  return owned.length === 1 ? (owned[0]?.id ?? null) : null;
}

/** The console home page. */
export const CONSOLE_HOME_HREF = '/console';
const COORDINATORS_LIST_HREF = '/console/coordinators';

/**
 * Where the caller's coordinator list lives. An owner of one organisation sees
 * it on the console home; everyone else uses the coordinators page.
 *
 * @param me - The caller's `read/me` answer.
 * @returns The page that lists the caller's coordinators.
 */
export function coordinatorsHref(me: ManageScopeSource & { is_network_admin: boolean }): string {
  if (me.is_network_admin) return COORDINATORS_LIST_HREF;
  const owned = me.orgs.filter((o) => o.org_type === 'aggregator' && !o.is_default);
  return owned.length === 1 ? CONSOLE_HOME_HREF : COORDINATORS_LIST_HREF;
}

/** The parts of `read/me` {@link selfAddOrgs} reads. */
interface SelfAddSource extends ManageScopeSource {
  kind: 'admin' | 'coordinator';
  is_network_admin: boolean;
  own_coordinator_account_id?: string | null | undefined;
  orgs: ReadonlyArray<ManageScopeSource['orgs'][number] & { name: string; role: string }>;
}

/**
 * The organisations an owner may add their own coordinator account to: those
 * they own and manage, aggregator organisations other than Default. The
 * network admin (the root's owner) is offered only the network admin org.
 * Empty for a coordinator and an owner who already has a coordinator account.
 * Mirrors the API's self-add checks.
 *
 * @param me - The caller's `read/me` answer.
 * @returns The organisations to offer, in `read/me` order.
 */
export function selfAddOrgs(me: SelfAddSource): Array<{ id: string; name: string }> {
  if (me.kind !== 'admin' || me.own_coordinator_account_id) return [];
  const ownsRoot =
    me.is_network_admin ||
    me.orgs.some((o) => o.org_type === 'network_facilitator' && o.role === 'owner');
  return me.orgs
    .filter(
      (o) =>
        o.role === 'owner' &&
        o.org_type === 'aggregator' &&
        !o.is_default &&
        (!ownsRoot || o.is_network_admin_org === true) &&
        canManageOrg(me, o.id),
    )
    .map((o) => ({ id: o.id, name: o.name }));
}
