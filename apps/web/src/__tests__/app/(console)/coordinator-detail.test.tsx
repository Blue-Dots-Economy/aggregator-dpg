/**
 * Server Component test: `(console)/console/coordinators/[id]`, who may open
 * a coordinator's page. The network admin sees only the coordinators of its
 * own team org: before it sets one up, and for a coordinator in any other
 * org, the page is missing.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MeResponse } from '@aggregator-dpg/shared-primitives/user-org';

const NOT_FOUND = 'NEXT_NOT_FOUND';
vi.mock('next/navigation', () => ({
  notFound: () => {
    throw new Error(NOT_FOUND);
  },
}));
vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/console-api.server', () => ({
  consoleRead: vi.fn(),
  consoleReadOptional: vi.fn(async () => null),
}));
vi.mock('@/lib/console-domains.server', () => ({ networkDomains: vi.fn(async () => []) }));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (key: string) => `console.${key}`),
  getFormatter: vi.fn(async () => ({ dateTime: () => '1 Jan 2026' })),
}));
vi.mock('@/components/shell/Topbar', () => ({
  Topbar: ({ title }: { title: React.ReactNode }) => <h1>{title}</h1>,
}));
vi.mock('@/components/console/ConsoleUi', () => ({
  BackLink: () => null,
  ConsoleStatusPill: () => null,
}));
vi.mock('@/components/console/CopyButton', () => ({ CopyButton: () => null }));
vi.mock('@/components/console/RolesPanel', () => ({ RolesPanel: () => null }));
vi.mock('@/components/console/CoordinatorActions', () => ({ CoordinatorActions: () => null }));

import ConsoleCoordinatorPage from '@/app/(console)/console/coordinators/[id]/page';
import { getConsoleActor } from '@/lib/console-actor';
import { consoleRead } from '@/lib/console-api.server';

const USER_ID = '00000000-0000-4000-8000-0000000000c1';
const TEAM_ID = '00000000-0000-4000-8000-0000000000aa';
const OTHER_ORG = '00000000-0000-4000-8000-0000000000bb';

/** The network admin; `teamId` is its team org, or none before setup. */
const networkAdmin = (teamId: string | null): MeResponse => ({
  kind: 'admin',
  user: { id: 'na', contact: { name: null, email: 'na@net.org', phone: null } },
  capabilities: ['network.administer'],
  orgs: teamId
    ? [
        {
          id: teamId,
          name: 'Network Team',
          slug: 'network-admin',
          org_type: 'aggregator',
          role: 'owner',
          is_default: false,
          is_network_admin_org: true,
          capabilities: ['org.manage'],
        },
      ]
    : [],
  is_network_admin: true,
});

/** A coordinator of `orgId`, as `GET /v1/user/read/:id` answers. */
const coordinatorIn = (orgId: string) => ({
  id: USER_ID,
  name: 'Coordinator One',
  status: 'active',
  org_id: orgId,
  contact: { name: 'Cora', email: 'cora@x.org', phone: null },
  serves: ['seeker'],
  created_at: '2026-01-01T00:00:00Z',
});

function mockPage(me: MeResponse, orgId: string) {
  vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me } as never);
  vi.mocked(consoleRead).mockResolvedValue(coordinatorIn(orgId) as never);
}

const open = () => ConsoleCoordinatorPage({ params: Promise.resolve({ id: USER_ID }) });

describe('console coordinator page — the network admin', () => {
  beforeEach(() => vi.clearAllMocks());

  it('is missing before the network admin sets up its team, without reading the coordinator', async () => {
    mockPage(networkAdmin(null), OTHER_ORG);
    await expect(open()).rejects.toThrow(NOT_FOUND);
    expect(consoleRead).not.toHaveBeenCalled();
  });

  it('is missing for a coordinator of another org, even when the API returns it', async () => {
    mockPage(networkAdmin(TEAM_ID), OTHER_ORG);
    await expect(open()).rejects.toThrow(NOT_FOUND);
  });

  it('shows a coordinator of its own team', async () => {
    mockPage(networkAdmin(TEAM_ID), TEAM_ID);
    render(await open());
    expect(screen.getByRole('heading', { name: 'Cora' })).toBeInTheDocument();
  });
});
