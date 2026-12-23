/**
 * Server Component test: `(console)/console/layout.tsx` — actor routing
 * (user & org Phase 5).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SessionData } from '@/lib/session';
import type { MeResponse } from '@aggregator-dpg/shared-primitives/user-org';

vi.mock('@/lib/server-session', () => ({ getSession: vi.fn() }));
vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/support-enabled.server', () => ({ fetchSupportEnabled: vi.fn(async () => false) }));
vi.mock('@/lib/features.server', () => ({ exchangeEnabled: vi.fn(async () => false) }));
const sidebarProps = vi.hoisted(() => ({ last: null as Record<string, unknown> | null }));
vi.mock('@/components/console/ConsoleSidebar', () => ({
  ConsoleSidebar: (props: Record<string, unknown>) => {
    sidebarProps.last = props;
    return <nav data-testid="console-nav" />;
  },
}));
vi.mock('@/components/console/ActingEndedNotice', () => ({
  ActingEndedNotice: () => <div data-testid="acting-ended-notice-slot" />,
}));
vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(async () => (key: string) => key),
}));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((url: string) => {
    throw new Error(`REDIRECT:${url}`);
  }),
}));
vi.mock('next/headers', () => ({
  headers: vi.fn(async () => ({
    get: (key: string) => (key === 'x-pathname' ? '/console' : null),
  })),
}));

import ConsoleLayout from '@/app/(console)/console/layout';
import { getSession } from '@/lib/server-session';
import { getConsoleActor } from '@/lib/console-actor';
import { fetchSupportEnabled } from '@/lib/support-enabled.server';
import { exchangeEnabled } from '@/lib/features.server';
import { redirect } from 'next/navigation';

const session = {
  sub: 's',
  accessToken: 't',
  refreshToken: 'r',
  idToken: 'i',
  accessTokenExp: Date.now() + 1e6,
  refreshTokenExp: Date.now() + 1e6,
  createdAt: 0,
  lastSeenAt: 0,
} as SessionData;

const me = (over: Partial<MeResponse>): MeResponse => ({
  kind: 'admin',
  user: { id: 'u', contact: { name: null, email: 'a@a.org', phone: null } },
  orgs: [],
  is_network_admin: false,
  ...over,
});

describe('<ConsoleLayout />', () => {
  beforeEach(() => vi.clearAllMocks());

  it('renders the console for an admin', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    const el = await ConsoleLayout({ children: <p>child</p> });
    expect(el).toBeTruthy();
    expect(redirect).not.toHaveBeenCalled();
  });

  it('offers Contact support when the API reports it enabled, and not otherwise', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    vi.mocked(fetchSupportEnabled).mockResolvedValueOnce(true);
    const on = (await ConsoleLayout({ children: null })) as { props: { supportEnabled: boolean } };
    expect(on.props.supportEnabled).toBe(true);
    vi.mocked(fetchSupportEnabled).mockResolvedValueOnce(false);
    const off = (await ConsoleLayout({ children: null })) as { props: { supportEnabled: boolean } };
    expect(off.props.supportEnabled).toBe(false);
  });

  it('sends a network admin without its team org to "Set up my team", with no Profile', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({
      ok: true,
      me: me({
        is_network_admin: true,
        capabilities: ['network.administer', 'org.manage'],
        orgs: [
          {
            id: 'root',
            name: 'Network',
            slug: 'network',
            org_type: 'network_facilitator',
            role: 'owner',
            is_network_admin_org: false,
            capabilities: ['network.administer'],
          },
        ],
      }),
    });
    const { render } = await import('@testing-library/react');
    render(await ConsoleLayout({ children: <p>child</p> }));
    expect(sidebarProps.last).toMatchObject({
      teamHref: '/console/team/setup',
      showProfile: false,
    });
  });

  it('shows the Exchange entry only with the feature on and the capability held', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    const { render } = await import('@testing-library/react');
    const shown = async (on: boolean, capabilities: string[] | null, isNetworkAdmin = false) => {
      vi.mocked(exchangeEnabled).mockResolvedValue(on);
      vi.mocked(getConsoleActor).mockResolvedValue({
        ok: true,
        me: me({ capabilities, is_network_admin: isNetworkAdmin }),
      });
      render(await ConsoleLayout({ children: null }));
      return sidebarProps.last?.['showExchange'];
    };
    expect(await shown(true, ['exchange.operate'])).toBe(true);
    expect(await shown(true, ['org.manage'])).toBe(false);
    expect(await shown(false, ['exchange.operate'])).toBe(false);
    // Access control off: only the network admin, as the API admits.
    expect(await shown(true, null, true)).toBe(true);
    expect(await shown(true, null, false)).toBe(false);
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
  });

  it('keeps the email row and drops an empty phone in the account card', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    const { render } = await import('@testing-library/react');
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    render(await ConsoleLayout({ children: <p>child</p> }));
    const bare = sidebarProps.last?.['account'] as {
      title: string;
      details: Array<{ value: string }>;
    };
    expect(bare.title).toBe('a@a.org');
    expect(bare.details.map((d) => d.value)).toEqual(['a@a.org']);

    vi.mocked(getConsoleActor).mockResolvedValue({
      ok: true,
      me: me({
        user: { id: 'u', contact: { name: 'Asha', email: 'a@a.org', phone: '+919000000001' } },
      }),
    });
    render(await ConsoleLayout({ children: <p>child</p> }));
    const account = sidebarProps.last?.['account'] as {
      title: string;
      details: Array<{ value: string }>;
    };
    expect(account.title).toBe('Asha');
    expect(account.details.map((d) => d.value)).toEqual(['a@a.org', '+919000000001']);
  });

  it('sends a coordinator to the portal', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({ kind: 'coordinator' }) });
    await expect(ConsoleLayout({ children: null })).rejects.toThrow();
    expect(redirect).toHaveBeenCalledWith('/dashboard');
  });

  it.each([
    ['not_provisioned', 'console_not_provisioned'],
    ['no_org', 'console_no_org'],
  ] as const)('signs out an admin the API refuses (%s)', async (reason, code) => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: false, reason });
    await expect(ConsoleLayout({ children: null })).rejects.toThrow();
    expect(redirect).toHaveBeenCalledWith(`/api/auth/logout?reason=${code}`);
  });

  it('sends a visitor without a session to login', async () => {
    vi.mocked(getSession).mockResolvedValue(null);
    await expect(ConsoleLayout({ children: null })).rejects.toThrow();
    expect(redirect).toHaveBeenCalledWith('/api/auth/login?returnTo=%2Fconsole');
  });

  it('leaves acting mode before reading the actor, returning to the console page', async () => {
    vi.mocked(getSession).mockResolvedValue({ ...session, actingAccountId: 'acc-1' });
    await expect(ConsoleLayout({ children: null })).rejects.toThrow();
    expect(redirect).toHaveBeenCalledWith('/api/auth/acting/leave?returnTo=%2Fconsole');
    expect(getConsoleActor).not.toHaveBeenCalled();
  });

  it('shows the acting-ended notice slot without leaving the console', async () => {
    vi.mocked(getSession).mockResolvedValue(session);
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: true, me: me({}) });
    const { render, screen } = await import('@testing-library/react');
    render(await ConsoleLayout({ children: <p>child</p> }));
    expect(screen.getByTestId('acting-ended-notice-slot')).toBeInTheDocument();
  });
});
