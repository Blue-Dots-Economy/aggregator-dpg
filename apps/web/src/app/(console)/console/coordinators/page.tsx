/**
 * Lists the coordinators the actor can reach, filtered by organisation, status
 * and served domain; each active filter shows as a chip that removes it.
 *
 * Newest first, paged by the API's cursor. Each row names the organisation the
 * coordinator belongs to, with its "known as" label when `ORG_KNOWN_AS_ENABLED`
 * is on. With access control on,
 * an Access column shows each coordinator's additional roles. The invite
 * button is hidden from a viewer who cannot invite. An owner without a
 * coordinator account of their own gets "Add myself to My Team" beside it, and
 * the owner's own account is tagged "You".
 */

import Link from 'next/link';
import { notFound, redirect } from 'next/navigation';
import { withRoleDisplayNames } from '@/lib/role-display';
import { getTranslations } from 'next-intl/server';
import type { OrgSearchResponse } from '@aggregator-dpg/shared-primitives/user-org';

type UserSearchOrg = OrgSearchResponse['orgs'][number];
import { consoleRead, consoleReadOptional } from '@/lib/console-api.server';
import { getConsoleActor, type ConsoleActorResult } from '@/lib/console-actor';
import { isKnownAsEnabled } from '@/lib/known-as-flag';
import {
  canInvite,
  canViewCoordinators,
  needsHomeOrgSetup,
  networkAdminOrgId,
  selfAddOrgs,
} from '@/lib/capabilities';
import { AddMyselfButton } from '@/components/console/SelfAddDialog';
import { ownerSelfAddMode } from '@/lib/features.server';
import { loadConsentContent } from '@/app/(public)/register/register-server';
import { RoleBadges } from '@/components/console/RoleBadges';
import { networkDomains, servedDomains } from '@/lib/console-domains.server';
import { DomainChips } from '@/components/console/DomainChips';
import { initialsOf } from '@/lib/initials';
import { Clock, Eye, UserCheck, Users } from 'lucide-react';
import { CountTile, type TileTone } from '@/components/console/CountTile';
import { CoordinatorFilters } from '@/components/console/CoordinatorFilters';
import { readReachableOrgs } from '@/lib/console-hierarchy.server';
import { orgOptionsInTreeOrder } from '@/lib/console-org-options';
import {
  ConsoleSection,
  ConsoleStatusPill,
  EmptyState,
  YouTag,
} from '@/components/console/ConsoleUi';
import { Topbar } from '@/components/shell/Topbar';
import { buttonClass } from '@/components/ui/button-class';
import { I } from '@/icons';
import {
  RolesResponseSchema,
  UserSearchResponseSchema,
} from '@aggregator-dpg/shared-primitives/user-org';

const STATUSES = ['active', 'pending'] as const;
const UUID_RE = /^[0-9a-f-]{36}$/i;

/** Coordinators read per status to count it; more show as "N+". */
const COUNT_LIMIT = 100;

/** The status filters shown as counts above the list. */
const COUNTED = ['all', 'active', 'pending'] as const;
type Counted = (typeof COUNTED)[number];

/** One active filter, shown as a removable chip. */
interface FilterChip {
  key: string;
  label: string;
  value: string;
}

/** The coordinators list URL with these filters. */
function listHref(filters: Readonly<Record<string, string>>): string {
  const q = new URLSearchParams(filters).toString();
  return q ? `/console/coordinators?${q}` : '/console/coordinators';
}

/** The filters without one of them. */
function omit(filters: Readonly<Record<string, string>>, key: string): Record<string, string> {
  return Object.fromEntries(Object.entries(filters).filter(([k]) => k !== key));
}

type Translate = Awaited<ReturnType<typeof getTranslations<'console'>>>;
type Status = (typeof STATUSES)[number];

/** The filters in use, as URL query values. */
function activeFilters(orgId?: string, status?: Status, serves?: string): Record<string, string> {
  return {
    ...(orgId ? { org_id: orgId } : {}),
    ...(status ? { status } : {}),
    ...(serves ? { serves } : {}),
  };
}

/** One removable chip per filter in use. */
function filterChips(
  t: Translate,
  f: Readonly<{
    orgId: string | undefined;
    status: Status | undefined;
    serves: string | undefined;
    orgName: string | undefined;
    servesLabel: string | undefined;
  }>,
): FilterChip[] {
  const chips: FilterChip[] = [];
  if (f.orgId) {
    chips.push({ key: 'org_id', label: t('coordinators.org_filter'), value: f.orgName ?? f.orgId });
  }
  if (f.status) {
    chips.push({
      key: 'status',
      label: t('coordinators.status_filter'),
      value: t(`status.${f.status}`),
    });
  }
  if (f.serves) {
    chips.push({
      key: 'serves',
      label: t('coordinators.serves_filter'),
      value: f.servesLabel ?? f.serves,
    });
  }
  return chips;
}

/**
 * Checks the viewer may use the page and returns the network admin's team org,
 * the only org its list shows. A network admin without a team goes to setup;
 * a viewer who cannot see coordinators gets a missing page.
 *
 * @param viewer - The viewer, from `read/me`; when it could not be read, nothing is checked here.
 * @returns The team org id for the network admin; `null` for an owner.
 */
function teamOrgOf(viewer: ConsoleActorResult): string | null {
  if (!viewer.ok) return null;
  if (needsHomeOrgSetup(viewer.me)) redirect('/console/team/setup');
  if (!canViewCoordinators(viewer.me)) notFound();
  return viewer.me.is_network_admin ? networkAdminOrgId(viewer.me) : null;
}

/**
 * The org filter: the one in the URL for an owner, ignored for the network
 * admin, whose list and counts always use its team org.
 *
 * @param teamOrgId - The network admin's team org, or `null`.
 * @param requested - The URL's `org_id`, if any.
 * @returns `orgId` for the filter controls and `searchOrgId` for the search and counts.
 */
function orgScope(
  teamOrgId: string | null,
  requested: string | undefined,
): { orgId: string | undefined; searchOrgId: string | undefined } {
  if (teamOrgId) return { orgId: undefined, searchOrgId: teamOrgId };
  const orgId = requested && UUID_RE.test(requested) ? requested : undefined;
  return { orgId, searchOrgId: orgId };
}

/**
 * The orgs the viewer owns, what it may do on the page, and which row is theirs.
 *
 * @param actor - The viewer, from `read/me`; nothing is offered when it could not be read.
 * @param offerSelfAdd - Whether to offer "Add myself": the deployment allows it and the network has domains to serve.
 * @param teamOrgId - The network admin's team org, the only org it lists; `null` for an owner.
 */
function viewerOf(
  actor: ConsoleActorResult,
  offerSelfAdd: boolean,
  teamOrgId: string | null,
): {
  ownedIds: ReadonlySet<string>;
  showInvite: boolean;
  addSelfOrgs: Array<{ id: string; name: string }>;
  ownAccountId: string | null;
} {
  if (!actor.ok) {
    return { ownedIds: new Set(), showInvite: false, addSelfOrgs: [], ownAccountId: null };
  }
  return {
    ownedIds: new Set(teamOrgId ? [teamOrgId] : actor.me.orgs.map((o) => o.id)),
    // Same gate the sidebar link used to apply, now checked here instead.
    showInvite: canInvite(actor.me),
    addSelfOrgs: offerSelfAdd ? selfAddOrgs(actor.me) : [],
    ownAccountId: actor.me.own_coordinator_account_id ?? null,
  };
}

export default async function ConsoleCoordinatorsPage({
  searchParams,
}: Readonly<{
  searchParams: Promise<{ status?: string; org_id?: string; serves?: string; cursor?: string }>;
}>) {
  const t = await getTranslations('console');
  const teamOrgId = teamOrgOf(await getConsoleActor());
  const params = await searchParams;
  const status = STATUSES.find((s) => s === params.status);
  const { orgId, searchOrgId } = orgScope(teamOrgId, params.org_id);
  // The search needs the network's domains to check `serves`; it still runs
  // alongside the organisation and actor reads.
  const searchAfterDomains = async () => {
    const domains = await networkDomains();
    const serves = domains.find((d) => d.id === params.serves)?.id;
    const page = await consoleRead('/v1/user/search', UserSearchResponseSchema, {
      filter: {
        ...(status ? { status } : {}),
        ...(searchOrgId ? { org_id: searchOrgId } : {}),
        ...(serves ? { serves } : {}),
      },
      limit: 50,
      ...(params.cursor ? { cursor: params.cursor } : {}),
    });
    return { domains, serves, page };
  };
  const [{ domains, serves, page }, orgs, actor] = await Promise.all([
    searchAfterDomains(),
    readReachableOrgs(),
    getConsoleActor(),
  ]);
  // The network admin's team takes its own account whatever the mode, as the API allows.
  const selfAddOn = teamOrgId !== null || (await ownerSelfAddMode()) !== 'off';
  const { ownedIds, showInvite, addSelfOrgs, ownAccountId } = viewerOf(
    actor,
    selfAddOn && domains.length > 0,
    teamOrgId,
  );
  // Users are visible only in the orgs the viewer owns, so filters and counts use those.
  const ownOrgs = orgs.filter((o) => ownedIds.has(o.id));
  const counts = await countCoordinators(ownOrgs, searchOrgId, serves);
  const knownAs = isKnownAsEnabled();
  const orgOptions = orgOptionsInTreeOrder(ownOrgs, knownAs);
  const orgById = new Map(ownOrgs.map((o) => [o.id, o]));
  const keep = activeFilters(orgId, status, serves);
  const chips = filterChips(t, {
    orgId,
    status,
    serves,
    orgName: orgId ? orgById.get(orgId)?.name : undefined,
    servesLabel: domains.find((d) => d.id === serves)?.label,
  });
  // Roles are null when access control is off: no Access column then.
  const showAccess = page.users.some((u) => Array.isArray(u.roles));
  const [catalogue, consent] = await Promise.all([
    showAccess ? consoleReadOptional('/v1/roles', RolesResponseSchema) : null,
    addSelfOrgs.length > 0 ? loadConsentContent() : null,
  ]);
  const roleNames = Object.fromEntries(
    withRoleDisplayNames(catalogue?.roles ?? [], t('roles.base_role_name')).map((r) => [
      r.key,
      r.name,
    ]),
  );
  return (
    <>
      <Topbar title={t('coordinators.heading')} subtitle={t('coordinators.subtitle')} />
      <div className="flex flex-col gap-6">
        <div className="grid grid-cols-2 gap-3.5 lg:grid-cols-3">
          {COUNTED.map((f) => {
            const c = counts[f];
            const rest = omit(keep, 'status');
            const { icon: Icon, tone } = COUNT_TILE[f];
            const selected = (status ?? 'all') === f;
            return (
              <CountTile
                key={f}
                icon={<Icon size={20} strokeWidth={2} />}
                tone={tone}
                label={t(`org_home.tile.${f}.label`)}
                count={c.more ? `${c.n}+` : String(c.n)}
                sub={
                  f === 'pending' && c.n === 0
                    ? t('org_home.tile.pending.none')
                    : t(`org_home.tile.${f}.sub`)
                }
                muted={f === 'pending' && c.n === 0}
                selected={selected}
                showLabel={t('org_home.tile_show')}
                showingLabel={t('org_home.tile_showing')}
                href={listHref(f === 'all' ? rest : { ...rest, status: f })}
              />
            );
          })}
        </div>
        <ConsoleSection flush>
          <div className="flex flex-wrap items-center gap-3 border-b border-(--bd-border-soft) px-[18px] py-3.5">
            <h2 className="flex items-center gap-2 font-display text-[15px] font-bold text-ink-900">
              {t('coordinators.heading')}
              <span className="rounded-full bg-(--bd-border-soft) px-2 text-[12px] font-bold text-ink-500">
                {page.next_cursor ? `${page.users.length}+` : page.users.length}
              </span>
            </h2>
            <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
              <CoordinatorFilters
                action="/console/coordinators"
                values={{ orgId: orgId ?? '', status: status ?? '', serves: serves ?? '' }}
                orgs={orgOptions}
                domains={domains}
              />
              {addSelfOrgs.length > 0 ? (
                <AddMyselfButton
                  orgs={addSelfOrgs}
                  domains={domains}
                  consent={consent?.aggregator ?? null}
                  askPhone={actor.ok && !actor.me.user.contact.phone}
                />
              ) : null}
              {showInvite ? (
                <Link className={buttonClass('primary')} href="/console/invite">
                  <I.mail size={14} />
                  {t('nav.invite')}
                </Link>
              ) : null}
            </div>
          </div>
          {chips.length > 0 ? (
            <div className="flex flex-wrap items-center gap-2 border-b border-(--bd-border-soft) px-5 py-3">
              {chips.map((c) => (
                <Link
                  key={c.key}
                  href={listHref(omit(keep, c.key))}
                  aria-label={t('coordinators.clear_filter', { label: c.label })}
                  className="inline-flex items-center gap-1.5 rounded-full bg-[var(--bd-tint-primary)] px-3 py-1 text-[12.5px] text-primary-600 hover:underline"
                >
                  <span className="text-ink-500">{c.label}:</span>
                  <span className="font-semibold">{c.value}</span>
                  <I.x size={12} />
                </Link>
              ))}
              <Link
                href="/console/coordinators"
                className="text-[12.5px] text-ink-500 hover:text-ink-700 hover:underline"
              >
                {t('coordinators.clear_all')}
              </Link>
            </div>
          ) : null}
          {page.users.length === 0 ? (
            <EmptyState>{t('coordinators.empty')}</EmptyState>
          ) : (
            <div className="scroll-x max-h-[min(640px,70vh)] overflow-auto overscroll-contain">
              <table className="bd-table">
                <thead className="sticky top-0 z-[1]">
                  <tr>
                    <th>{t('coordinators.coordinator')}</th>
                    <th>{t('coordinators.organisation')}</th>
                    <th>{t('coordinators.status')}</th>
                    <th>{t('coordinators.serves')}</th>
                    {showAccess ? <th>{t('coordinators.access')}</th> : null}
                    <th>{t('org_home.col_action')}</th>
                  </tr>
                </thead>
                <tbody>
                  {page.users.map((u) => (
                    <tr key={u.id}>
                      <td>
                        <div className="flex min-w-0 items-center gap-3">
                          <span
                            aria-hidden="true"
                            className="grid h-[34px] w-[34px] flex-none place-items-center rounded-full bg-(--bd-primary-50) text-[12px] font-bold text-(--bd-primary-600)"
                          >
                            {initialsOf(u.contact.name ?? u.contact.email)}
                          </span>
                          <div className="min-w-0">
                            <div className="flex min-w-0 items-center gap-2">
                              <Link
                                className="block truncate font-bold text-ink-900 hover:text-(--bd-primary-600) hover:underline"
                                href={`/console/coordinators/${u.id}`}
                              >
                                {u.contact.name ?? u.contact.email}
                              </Link>
                              {u.id === ownAccountId ? <YouTag label={t('org_home.you')} /> : null}
                            </div>
                            {u.contact.name ? (
                              <div className="truncate text-[12.5px] text-ink-500">
                                {u.contact.email}
                              </div>
                            ) : null}
                          </div>
                        </div>
                      </td>
                      <td>
                        <OrgCell
                          showKnownAs={knownAs}
                          org={u.org_id ? orgById.get(u.org_id) : undefined}
                          registeredName={u.name}
                        />
                      </td>
                      <td>
                        <ConsoleStatusPill status={u.status} />
                      </td>
                      <td>
                        <DomainChips domains={servedDomains(u.serves, domains)} />
                      </td>
                      {showAccess ? (
                        <td>
                          <RoleBadges roles={u.roles ?? []} names={roleNames} />
                        </td>
                      ) : null}
                      <td className="whitespace-nowrap">
                        <Link
                          href={`/console/coordinators/${u.id}`}
                          aria-label={t('org_home.view_named', {
                            name: u.contact.name ?? u.contact.email,
                          })}
                          title={t('org_home.view')}
                          className="inline-grid h-8 w-8 place-items-center rounded-lg text-ink-500 hover:bg-(--bd-primary-50) hover:text-(--bd-primary-600)"
                        >
                          <Eye size={17} />
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </ConsoleSection>
        {page.next_cursor ? (
          <div>
            <a
              className={buttonClass('ghost')}
              href={`/console/coordinators?${new URLSearchParams({ ...keep, cursor: page.next_cursor }).toString()}`}
            >
              {t('coordinators.next')}
              <I.chevR size={14} />
            </a>
          </div>
        ) : null}
      </div>
    </>
  );
}

/** The organisation a coordinator belongs to, linked, with its "known as" label when shown. */
function OrgCell({
  org,
  registeredName,
  showKnownAs,
}: Readonly<{
  org: UserSearchOrg | undefined;
  registeredName: string;
  showKnownAs: boolean;
}>) {
  if (!org) return <span className="text-ink-700">{registeredName}</span>;
  const knownAs = showKnownAs ? (org.known_as_name ?? org.known_as) : null;
  return (
    <div className="flex flex-col gap-0.5">
      <div className="flex flex-wrap items-center gap-2">
        <Link
          className="text-ink-800 hover:text-primary-600 hover:underline"
          href={`/console/orgs/${org.id}`}
        >
          {org.name}
        </Link>
        {knownAs ? (
          <span className="rounded-md bg-[var(--bd-tint-primary)] px-1.5 py-0.5 text-[11.5px] font-semibold text-primary-600">
            {knownAs}
          </span>
        ) : null}
      </div>
    </div>
  );
}

const COUNT_TILE: Record<Counted, { icon: typeof Users; tone: TileTone }> = {
  all: { icon: Users, tone: 'primary' },
  active: { icon: UserCheck, tone: 'green' },
  pending: { icon: Clock, tone: 'amber' },
};

/**
 * Counts the coordinators in reach by status. Without a domain filter the
 * total and pending counts are exact, from the organisations; the others
 * are counted from up to {@link COUNT_LIMIT} coordinators per status.
 *
 * @param orgs - The organisations in reach, with their counts.
 * @param orgId - The organisation filter, if any.
 * @param serves - The domain filter, if any.
 * @returns Each count, and whether more exist than were counted.
 */
async function countCoordinators(
  orgs: ReadonlyArray<UserSearchOrg>,
  orgId: string | undefined,
  serves: string | undefined,
): Promise<Record<Counted, { n: number; more: boolean }>> {
  const read = async (status?: 'active' | 'pending') => {
    const r = await consoleRead('/v1/user/search', UserSearchResponseSchema, {
      filter: {
        ...(status ? { status } : {}),
        ...(orgId ? { org_id: orgId } : {}),
        ...(serves ? { serves } : {}),
      },
      limit: COUNT_LIMIT,
    });
    return { n: r.users.length, more: r.next_cursor !== null };
  };
  const scope = orgId ? orgs.filter((o) => o.id === orgId) : orgs;
  const exact = (n: number) => ({ n, more: false });
  const [active, all, pending] = await Promise.all([
    read('active'),
    serves ? read() : exact(scope.reduce((n, o) => n + o.coordinator_count, 0)),
    serves ? read('pending') : exact(scope.reduce((n, o) => n + o.pending_count, 0)),
  ]);
  return { all, active, pending };
}
