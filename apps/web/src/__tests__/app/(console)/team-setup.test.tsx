/**
 * Server Component test: `(console)/console/team/setup` — "Set up my team".
 * Only the network admin gets the form, and only until its team org exists.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen } from '@testing-library/react';
import type { MeOrg, MeResponse } from '@aggregator-dpg/shared-primitives/user-org';

vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (key: string) => `console.${key}`),
}));
vi.mock('@/lib/org-schema.server', () => ({
  loadOrgSchema: vi.fn(async () => ({ schema: { type: 'object' }, uiSchema: {} })),
}));
vi.mock('@/app/(public)/register/register-server', () => ({
  loadConsentContent: vi.fn(async () => null),
}));
vi.mock('@/lib/console-domains.server', () => ({
  networkDomains: vi.fn(async () => [{ id: 'seeker', label: 'Seekers' }]),
}));
vi.mock('@/components/shell/Topbar', () => ({
  Topbar: ({ title }: { title: string }) => <h1>{title}</h1>,
}));
vi.mock('@/components/console/HomeOrgSetupForm', () => ({
  HomeOrgSetupForm: ({
    ownerEmail,
    ownerPhone,
  }: {
    ownerEmail: string;
    ownerPhone: string | null;
  }) => <p data-testid="setup-form">{`${ownerEmail} ${ownerPhone ?? 'no-phone'}`}</p>,
}));

import ConsoleTeamSetupPage from '@/app/(console)/console/team/setup/page';
import { getConsoleActor } from '@/lib/console-actor';
import { networkDomains } from '@/lib/console-domains.server';

const org = (over: Partial<MeOrg>): MeOrg => ({
  id: 'root',
  name: 'Network',
  slug: 'network',
  org_type: 'network_facilitator',
  role: 'owner',
  is_default: false,
  is_network_admin_org: false,
  capabilities: ['network.administer'],
  ...over,
});

const me = (over: Partial<MeResponse>): MeResponse => ({
  kind: 'admin',
  user: { id: 'u', contact: { name: null, email: 'na@net.org', phone: null } },
  orgs: [org({})],
  is_network_admin: true,
  ...over,
});

describe('console team setup page', () => {
  beforeEach(() => vi.clearAllMocks());

  it('shows the form to a network admin without its team org', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    render(await ConsoleTeamSetupPage());
    expect(screen.getByTestId('setup-form')).toHaveTextContent('na@net.org no-phone');
  });

  it("pre-fills the network admin's phone on record", async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({
      ok: true,
      me: me({
        user: { id: 'u', contact: { name: null, email: 'na@net.org', phone: '+919000000111' } },
      }),
    });
    render(await ConsoleTeamSetupPage());
    expect(screen.getByTestId('setup-form')).toHaveTextContent('na@net.org +919000000111');
  });

  it('sends a network admin with its team org to My Team', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({
      ok: true,
      me: me({
        orgs: [org({}), org({ id: 'home', org_type: 'aggregator', is_network_admin_org: true })],
      }),
    });
    await expect(ConsoleTeamSetupPage()).rejects.toThrow('REDIRECT:/console/coordinators');
  });

  it('explains instead of showing the form when the network has no profile types', async () => {
    vi.mocked(networkDomains).mockResolvedValueOnce([]);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    render(await ConsoleTeamSetupPage());
    expect(screen.queryByTestId('setup-form')).toBeNull();
    expect(screen.getByText('console.home_setup.no_domains')).toBeInTheDocument();
  });

  it('is missing for an org owner', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue({
      ok: true,
      me: me({ is_network_admin: false, orgs: [org({ id: 'a', org_type: 'aggregator' })] }),
    });
    await expect(ConsoleTeamSetupPage()).rejects.toThrow('NOT_FOUND');
  });
});
