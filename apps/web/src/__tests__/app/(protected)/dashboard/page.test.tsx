/**
 * Full-page composition test: `(protected)/dashboard/page.tsx`.
 *
 * The dashboard is a single ~2200-line file with no sub-exports, so every
 * section (loading frame, tab shell, summary bar, stat cards, tile groups,
 * participant table, lifecycle/status filters, bulk selection + actions,
 * pagination, refresh) is exercised through the one default export,
 * `DashboardPageRoot`.
 *
 * Data + config hooks (`useDashboard`, `useAggregatorConfig`,
 * `useProfileRaw`) and the two service modules the page calls directly
 * (`dashboardService`, `DASHBOARD_BULK_ACTIONS`) are mocked as black boxes per
 * their exported shapes — no real network/BFF calls. `Topbar` and `Sidebar`-
 * adjacent chrome is not involved here (dashboard page renders no Sidebar);
 * `Topbar` itself is stubbed since its internals (language switcher, theme
 * toggle) are out of scope for this file and pull in Radix/next-intl chrome
 * unrelated to dashboard logic.
 *
 * Note on lifecycle filtering: the page's own `LIFECYCLE_FILTER_VALUES` is
 * `['all', 'draft', 'live']` only — `paused`/`account_only` are values the
 * `/v1/dashboard` API-level filter supports (see root CLAUDE.md) but
 * this page's dropdown does not surface them today, so only `all`/`draft`/
 * `live` are exercised below.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { fireEvent, render, screen, within, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { cloneElement, useSyncExternalStore } from 'react';
import type { ReactElement, ReactNode } from 'react';
import { ThemeModeProvider } from '@/lib/theme-mode';
import { AuthProvider } from '@/lib/auth-context';
import messages from '@/i18n/messages/en.json';
import { ResponseShapeError } from '@/lib/response-shape-error';
import { HttpError } from '@/services/http';
import type * as DashboardServiceModule from '@/services/dashboard.service';

// ---------------------------------------------------------------------------
// next/navigation — locally overridden (not the global setup.ts stub) so the
// `?lifecycle=` URL round-trip (`useLifecycleUrlFilter`) is actually
// observable. `replace()` updates a tiny external store and notifies
// subscribers via `useSyncExternalStore`, so a component reading
// `useSearchParams()` re-renders the same way it would under the real
// Next.js router. Built inside `vi.hoisted` so the (hoisted) `vi.mock` factory
// below can close over it without hitting the module TDZ.
// ---------------------------------------------------------------------------
const nav = vi.hoisted(() => {
  let searchParamsState = new URLSearchParams();
  let listeners: Array<() => void> = [];
  const subscribe = (listener: () => void) => {
    listeners.push(listener);
    return () => {
      listeners = listeners.filter((l) => l !== listener);
    };
  };
  const getSnapshot = () => searchParamsState;
  const push = { fn: null as unknown };
  const replace = { fn: null as unknown };
  const resetSearchParams = (init?: string) => {
    searchParamsState = new URLSearchParams(init ?? '');
    listeners.forEach((l) => l());
  };
  return { subscribe, getSnapshot, push, replace, resetSearchParams };
});
// `vi.fn` itself is safe to call inside `vi.hoisted`, but assigning it to a
// plain top-level const (read by the `vi.mock` factory below) is not — hence
// the indirection above, populated here where normal module order applies.
nav.push.fn = vi.fn();
nav.replace.fn = vi.fn((url: string) => {
  const qIndex = url.indexOf('?');
  nav.resetSearchParams(qIndex >= 0 ? url.slice(qIndex + 1) : undefined);
});
const mockPush = nav.push.fn as ReturnType<typeof vi.fn>;
const mockReplace = nav.replace.fn as ReturnType<typeof vi.fn>;

vi.mock('next/navigation', () => ({
  useRouter: () => ({
    push: (...args: unknown[]) => (nav.push.fn as (...a: unknown[]) => unknown)(...args),
    replace: (...args: unknown[]) => (nav.replace.fn as (...a: unknown[]) => unknown)(...args),
  }),
  usePathname: () => '/dashboard',
  useSearchParams: () => useSyncExternalStore(nav.subscribe, nav.getSnapshot, nav.getSnapshot),
}));

vi.mock('@/components/shell/Topbar', () => ({
  Topbar: ({ title, subtitle, right }: { title: string; subtitle?: string; right?: ReactNode }) => (
    <div data-testid="topbar">
      <h1>{title}</h1>
      {subtitle && <p>{subtitle}</p>}
      <div>{right}</div>
    </div>
  ),
}));

const mockUseDashboard = vi.fn();
vi.mock('@/hooks/useDashboard', () => ({
  useDashboard: (...args: unknown[]) => mockUseDashboard(...args),
}));

// `vi.hoisted` so these fixtures exist before the (hoisted) `vi.mock` factory
// below — which also runs at module-evaluation time — reads them.
const { CFG_FIXTURE, TWO_DOMAIN_CFG_FIXTURE, THREE_DOMAIN_CFG_FIXTURE } = vi.hoisted(() => {
  const cfg = {
    aggregator: { name: 'Test Aggregator' },
    brand: { short_name: 'Blue Dots', long_name: 'Blue Dots Portal', tagline: 'Test tagline' },
    network: { id: 'blue_dot' },
    domains: [{ id: 'seeker', label: 'Seeker', plural_label: 'Seekers', item_type: 'profile_1.0' }],
    dashboardBuckets: {},
  };
  const twoDomainCfg = {
    ...cfg,
    domains: [
      { id: 'seeker', label: 'Seeker', plural_label: 'Seekers', item_type: 'profile_1.0' },
      {
        id: 'provider',
        label: 'Provider',
        plural_label: 'Providers',
        item_type: 'job_posting_1.0',
      },
    ],
  };
  const threeDomainCfg = {
    ...cfg,
    domains: [
      ...twoDomainCfg.domains,
      {
        id: 'service_provider',
        label: 'Service Provider',
        plural_label: 'Service Providers',
        item_type: 'profile_1.0',
      },
    ],
  };
  return {
    CFG_FIXTURE: cfg,
    TWO_DOMAIN_CFG_FIXTURE: twoDomainCfg,
    THREE_DOMAIN_CFG_FIXTURE: threeDomainCfg,
  };
});
const mockUseAggregatorConfig = vi.fn(() => ({ data: CFG_FIXTURE }));
vi.mock('@/hooks/useAggregatorConfig', () => ({
  useAggregatorConfig: () => mockUseAggregatorConfig(),
  DEFAULT_AGGREGATOR_CONFIG: CFG_FIXTURE,
}));

const mockUseProfileRaw = vi.fn(() => ({ data: { type: 'seeker', serves: ['seeker'] } }));
vi.mock('@/hooks/useProfile', () => ({
  useProfileRaw: () => mockUseProfileRaw(),
}));

const mockDashboardServiceDashboard = vi.fn();
vi.mock('@/services/dashboard.service', async (importOriginal) => ({
  ...(await importOriginal<typeof DashboardServiceModule>()),
  dashboardService: {
    dashboard: (...args: unknown[]) => mockDashboardServiceDashboard(...args),
  },
}));

const runExportSelected = vi.fn(async () => {});
vi.mock('@/services/bulk-actions', () => ({
  DASHBOARD_BULK_ACTIONS: [
    {
      id: 'export_selected_csv',
      labelKey: 'bulk.exportSelected',
      icon: 'download',
      kind: 'client',
      run: (...args: unknown[]) => runExportSelected(...args),
    },
  ],
}));

const mockVerificationScreen = vi.fn();
const mockVerify = vi.fn();
vi.mock('@/services/verification.service', () => ({
  verificationService: {
    screen: (...args: unknown[]) => mockVerificationScreen(...args),
    verify: (...args: unknown[]) => mockVerify(...args),
  },
}));

import DashboardPageRoot from '@/app/(protected)/dashboard/page';

/** Wraps the page in the app's providers around one query client. */
function pageTree(client: QueryClient, ui: ReactElement): ReactElement {
  return (
    <QueryClientProvider client={client}>
      <NextIntlClientProvider locale="en" messages={messages}>
        <AuthProvider
          initialUser={{ id: 'u1', name: 'Coord', org: '', email: 'coord@example.com' }}
        >
          <ThemeModeProvider>{ui}</ThemeModeProvider>
        </AuthProvider>
      </NextIntlClientProvider>
    </QueryClientProvider>
  );
}

function renderPage(ui: ReactElement = <DashboardPageRoot />) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(pageTree(client, ui));
  return { ...view, rerenderPage: () => view.rerender(pageTree(client, cloneElement(ui))) };
}

/** Builds a raw `/api/dashboard` item, shaped as `toSeekerRow` expects. */
function rawItem(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    profile_item_id: 'p1',
    name: 'Alice Seeker',
    profile_status: 'active',
    profile_completion_pct: 100,
    profile_created_at: '2024-01-01T00:00:00.000Z',
    profile_last_updated_at: '2024-01-02T00:00:00.000Z',
    initiated: { create: 1, accept: 0, reject: 0, cancel: 0 },
    received: { create: 0, accept: 0, reject: 0, cancel: 0 },
    actionable_tags: [],
    ...overrides,
  };
}

function rollupFixture(overrides: Record<string, unknown> = {}) {
  return {
    total_items: 120,
    complete_profiles: 80,
    has_applications: 40,
    by_status: { new: 10, active: 90, at_risk: 15, inactive: 5 },
    by_initiated_action_status: { create: 5, accept: 3, reject: 1, cancel: 0 },
    by_received_action_status: { create: 2, accept: 1, reject: 0, cancel: 0 },
    total_users: 100,
    avg_items_per_user: 1.2,
    avg_actions_per_user: 0.5,
    mode_wise_counts: {},
    ...overrides,
  };
}

function dashboardPageFixture(
  opts: {
    domain?: string;
    items?: Record<string, unknown>[];
    rollup?: Record<string, unknown>;
    totalMatching?: number;
  } = {},
) {
  const domain = opts.domain ?? 'seeker';
  const items = opts.items ?? [
    rawItem({ profile_item_id: 'p1', name: 'Alice Seeker', profile_completion_pct: 100 }),
    rawItem({
      profile_item_id: 'p2',
      name: 'Bob Draft',
      profile_status: 'new',
      profile_completion_pct: 40,
      profile_created_at: '2024-01-05T00:00:00.000Z',
    }),
  ];
  return {
    by_domain: {
      [domain]: {
        rollup: rollupFixture(opts.rollup),
        items,
        total_matching: opts.totalMatching ?? items.length,
        next_cursor: null,
      },
    },
    metadata: { last_computed_at: '2024-01-01T00:00:00.000Z', ttl_seconds: 60, refreshed: false },
  };
}

describe('<DashboardPageRoot />', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    nav.resetSearchParams();
    mockUseAggregatorConfig.mockReturnValue({ data: CFG_FIXTURE });
    mockUseProfileRaw.mockReturnValue({ data: { type: 'seeker', serves: ['seeker'] } });
    mockUseDashboard.mockReturnValue({
      data: dashboardPageFixture(),
      isLoading: false,
      isError: false,
    });
    mockDashboardServiceDashboard.mockResolvedValue(dashboardPageFixture());
  });

  describe('root loading gate', () => {
    it('renders the loading frame until the profile type resolves', () => {
      mockUseProfileRaw.mockReturnValue({ data: undefined });
      renderPage();
      expect(screen.getByText('Loading…')).toBeInTheDocument();
      // Data hooks for the tabs are never reached before the profile resolves.
      expect(mockUseDashboard).not.toHaveBeenCalled();
    });
  });

  describe('shell', () => {
    it('renders the Topbar title/subtitle from aggregator config and an Add Participants action', async () => {
      renderPage();
      expect(screen.getByRole('heading', { name: 'My Blue Dots' })).toBeInTheDocument();
      expect(screen.getByText('Test tagline')).toBeInTheDocument();
      const addBtn = screen.getByRole('button', { name: /Add Participants/i });
      await userEvent.click(addBtn);
      expect(mockPush).toHaveBeenCalledWith('/onboarding');
    });

    it('renders no domain tabs for a single-domain aggregator', () => {
      renderPage();
      expect(screen.queryByRole('tablist', { name: 'Profile Type' })).not.toBeInTheDocument();
    });

    it('renders the Providers tab directly when the aggregator profile type is "provider"', () => {
      // `tabItems` always resolves to exactly one entry (seeker XOR provider,
      // picked by the aggregator's own `aggregatorType`) — there is no
      // multi-tab strip to click between in the current implementation, so
      // this exercises `isProviderLike`/`ProvidersTab` via the profile type
      // rather than a tab click.
      mockUseAggregatorConfig.mockReturnValue({ data: TWO_DOMAIN_CFG_FIXTURE });
      mockUseProfileRaw.mockReturnValue({ data: { type: 'provider', serves: ['provider'] } });
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ domain: 'provider' }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      // Provider-tab-only copy: search placeholder differs from the seeker tab.
      expect(screen.getByPlaceholderText('Search org, role, ID…')).toBeInTheDocument();
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
    });
  });

  describe('domain tabs', () => {
    const selectedTab = () =>
      within(screen.getByRole('tablist', { name: 'Profile Type' })).getByRole('tab', {
        selected: true,
      });

    beforeEach(() => {
      window.localStorage.clear();
      mockUseAggregatorConfig.mockReturnValue({ data: TWO_DOMAIN_CFG_FIXTURE });
      mockUseProfileRaw.mockReturnValue({
        data: { type: 'seeker', serves: ['seeker', 'provider'] },
      });
    });

    it('opens on the first served domain with a tab for every served domain', () => {
      renderPage();
      const tabs = within(screen.getByRole('tablist', { name: 'Profile Type' })).getAllByRole(
        'tab',
      );
      expect(tabs.map((tab) => tab.textContent?.replace(/\d+/g, '').trim())).toEqual([
        'Seekers',
        'Providers',
      ]);
      expect(selectedTab()).toHaveTextContent('Seekers');
      expect(screen.queryByPlaceholderText('Search org, role, ID…')).not.toBeInTheDocument();
    });

    it('switches to the clicked domain and keeps it in the URL', () => {
      // One stable result per domain: a fresh object per render loops the page's effects.
      const results = {
        seeker: { data: dashboardPageFixture(), isLoading: false, isError: false },
        provider: {
          data: dashboardPageFixture({ domain: 'provider' }),
          isLoading: false,
          isError: false,
        },
      };
      mockUseDashboard.mockImplementation((q?: { domain?: string }) =>
        q?.domain === 'provider' ? results.provider : results.seeker,
      );
      renderPage();
      fireEvent.click(screen.getByRole('tab', { name: /Providers/ }));
      expect(mockReplace).toHaveBeenCalledWith('/dashboard?domain=provider', { scroll: false });
      expect(screen.getByPlaceholderText('Search org, role, ID…')).toBeInTheDocument();
      expect(selectedTab()).toHaveTextContent('Providers');
    });

    it('moves to the next domain with the arrow keys and wraps around', () => {
      renderPage();
      fireEvent.keyDown(selectedTab(), { key: 'ArrowRight' });
      expect(selectedTab()).toHaveTextContent('Providers');
      expect(selectedTab()).toHaveFocus();
      fireEvent.keyDown(selectedTab(), { key: 'ArrowRight' });
      expect(selectedTab()).toHaveTextContent('Seekers');
    });

    it("shows each domain's participant count from the dashboard rollup", () => {
      const seeker = dashboardPageFixture({ rollup: { total_items: 128 } });
      const provider = dashboardPageFixture({ domain: 'provider', rollup: { total_items: 42 } });
      const both = {
        data: { ...seeker, by_domain: { ...seeker.by_domain, ...provider.by_domain } },
        isLoading: false,
        isError: false,
      };
      mockUseDashboard.mockReturnValue(both);
      renderPage();
      expect(screen.getByRole('tab', { name: 'Seekers 128' })).toBeInTheDocument();
      expect(screen.getByRole('tab', { name: 'Providers 42' })).toBeInTheDocument();
    });

    it('shows no count for a domain missing from the payload', () => {
      renderPage();
      expect(screen.getByRole('tab', { name: 'Providers' })).toBeInTheDocument();
    });

    it('opens on the domain named in the URL', () => {
      nav.resetSearchParams('domain=provider');
      renderPage();
      expect(selectedTab()).toHaveTextContent('Providers');
    });

    it('shows the no-profile-types notice, and fetches nothing, for a coordinator serving none', () => {
      mockUseProfileRaw.mockReturnValue({ data: { type: null, serves: [] } });
      renderPage();
      expect(screen.queryByText('Loading…')).not.toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      expect(
        screen.getByRole('heading', { name: "You don't have access yet" }),
      ).toBeInTheDocument();
      expect(screen.getByText('coord@example.com')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Sign out' })).toBeInTheDocument();
      expect(mockUseDashboard).not.toHaveBeenCalled();
    });

    it('shows a load error with a retry, not the no-access notice, when the profile fails to load', () => {
      const refetch = vi.fn();
      mockUseProfileRaw.mockReturnValue({
        data: undefined,
        isError: true,
        isFetching: false,
        refetch,
      });
      mockUseAggregatorConfig.mockReturnValue({ data: CFG_FIXTURE, refetch: vi.fn() });
      renderPage();
      expect(
        screen.getByRole('heading', { name: "We couldn't load your account details" }),
      ).toBeInTheDocument();
      expect(screen.queryByText("You don't have access yet")).not.toBeInTheDocument();
      expect(screen.queryByRole('tab')).not.toBeInTheDocument();
      fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
      expect(refetch).toHaveBeenCalled();
    });
  });

  describe('multi-domain routing', () => {
    it('requests its OWN domain for a third-domain aggregator, not domains[0]', () => {
      // Regression: the branch was `primaryDomain === cfg.domains[1].id`, which
      // assumed exactly two domains in seeker-then-provider order. A
      // service_provider coordinator matched neither branch, fell through to the
      // seeker view, and that view fetched `domains[0]` — so the dashboard was
      // headed "Seekers" and asked for seeker data the coordinator does not own.
      mockUseAggregatorConfig.mockReturnValue({ data: THREE_DOMAIN_CFG_FIXTURE });
      mockUseProfileRaw.mockReturnValue({
        data: { type: 'service_provider', serves: ['service_provider'] },
      });
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ domain: 'service_provider' }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      const domains = mockUseDashboard.mock.calls
        .map((c) => (c[0] as { domain?: string } | undefined)?.domain)
        .filter((d): d is string => typeof d === 'string');
      expect(domains).toContain('service_provider');
      expect(domains).not.toContain('seeker');
    });

    it('labels a third-domain dashboard from its own domain label', () => {
      mockUseAggregatorConfig.mockReturnValue({ data: THREE_DOMAIN_CFG_FIXTURE });
      mockUseProfileRaw.mockReturnValue({
        data: { type: 'service_provider', serves: ['service_provider'] },
      });
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ domain: 'service_provider' }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      // The table heading uses the domain's SINGULAR `label`, so a
      // service_provider coordinator reads "Service Provider Activity & Status"
      // and never the seeker heading it used to get.
      // Asserted on rendered text rather than a heading role — the table
      // heading is not an <h*> element.
      const rendered = document.body.textContent ?? '';
      expect(rendered).toMatch(/Service Provider Activity & Status/i);
      expect(rendered).not.toMatch(/\bSeekers? Activity & Status/i);
    });
  });

  describe('SeekersTab data states', () => {
    it('shows the loading card while the dashboard query is in flight', () => {
      mockUseDashboard.mockReturnValue({ data: undefined, isLoading: true, isError: false });
      renderPage();
      expect(screen.getByText('Loading…')).toBeInTheDocument();
    });

    it('shows the error card when the dashboard query fails', () => {
      mockUseDashboard.mockReturnValue({ data: undefined, isLoading: false, isError: true });
      renderPage();
      expect(screen.getByText('Failed to load. Please try again.')).toBeInTheDocument();
    });

    it('renders stat cards, tiles, and table rows for a populated response', () => {
      renderPage();
      // SummaryBar total (rollup.total_items).
      expect(screen.getByText('120 total')).toBeInTheDocument();
      // Stat cards, keyed off rollup.by_status.
      expect(screen.getByText('90')).toBeInTheDocument(); // active
      expect(screen.getByText('15')).toBeInTheDocument(); // at_risk
      expect(screen.getByText('5')).toBeInTheDocument(); // inactive
      expect(screen.getByText('10')).toBeInTheDocument(); // new
      // Table rows.
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
      expect(screen.getByText('Bob Draft')).toBeInTheDocument();
    });

    it('shows the joining day in India time, as the date filter reads it', () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          items: [rawItem({ profile_created_at: '2026-11-30T20:00:00.000Z' })],
        }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      expect(screen.getByText('Dec 01, 2026')).toBeInTheDocument();
      expect(screen.queryByText('Nov 30, 2026')).toBeNull();
    });

    it('renders the empty state (zero rows, dash-fallback stat cards)', () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          items: [],
          rollup: { total_items: 0, complete_profiles: 0, has_applications: 0, by_status: {} },
          totalMatching: 0,
        }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      expect(screen.getByText('0 total')).toBeInTheDocument();
      // active/at_risk/inactive all fall back to the em-dash when absent.
      expect(screen.getAllByText('—').length).toBeGreaterThan(0);
      expect(screen.getByText('Showing 0–0 of 0')).toBeInTheDocument();
    });
  });

  describe('filters panel', () => {
    async function openFilters() {
      await userEvent.click(screen.getByRole('button', { name: /^Filters/ }));
      return screen.getByRole('dialog', { name: 'All filters' });
    }

    it('keeps only the search box and the Filters button in the bar', () => {
      renderPage();
      expect(screen.queryByLabelText('Lifecycle')).toBeNull();
      expect(screen.queryByLabelText('From')).toBeNull();
      expect(screen.queryByRole('combobox', { name: /joined/i })).toBeNull();
      expect(screen.getByRole('button', { name: 'Filters' })).toHaveAttribute(
        'aria-expanded',
        'false',
      );
    });

    it('shows the sections in order, with no Apply or Cancel', async () => {
      renderPage();
      const panel = await openFilters();
      const legends = within(panel)
        .getAllByRole('group')
        .map((g) => g.querySelector('legend')?.textContent);
      expect(legends).toEqual(['Lifecycle', 'Profile status', 'Date joined']);
      expect(within(panel).getByRole('button', { name: 'Clear all' })).toBeInTheDocument();
      expect(within(panel).queryByRole('button', { name: 'Cancel' })).toBeNull();
      expect(within(panel).queryByRole('button', { name: 'Apply' })).toBeNull();
      expect(within(panel).getByRole('button', { name: 'Close' })).toBeInTheDocument();
    });

    it('narrows rows by profile status at once, keeps the rollup and counts the filter', async () => {
      renderPage();
      const panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'Draft' }));
      expect(screen.getByRole('dialog', { name: 'All filters' })).toBeInTheDocument();
      expect(screen.queryByText('Alice Seeker')).not.toBeInTheDocument();
      expect(screen.getByText('Bob Draft')).toBeInTheDocument();
      expect(screen.getByText('120 total')).toBeInTheDocument();
      expect(mockReplace).toHaveBeenLastCalledWith('/dashboard?lifecycle=draft', { scroll: false });
      expect(screen.getByRole('button', { name: /^Filters\s*1$/ })).toBeInTheDocument();
      await userEvent.click(within(panel).getByRole('button', { name: 'Draft' }));
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
      expect(mockReplace).toHaveBeenLastCalledWith('/dashboard', { scroll: false });
      expect(screen.getByRole('button', { name: 'Filters' })).toBeInTheDocument();
    });

    it('reads the profile status from the URL on mount', async () => {
      nav.resetSearchParams('lifecycle=draft');
      renderPage();
      expect(screen.queryByText('Alice Seeker')).not.toBeInTheDocument();
      const panel = await openFilters();
      expect(within(panel).getByRole('button', { name: 'Draft' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
    });

    it('treats an unknown profile status in the URL as no filter', async () => {
      nav.resetSearchParams('lifecycle=bogus');
      renderPage();
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
      expect(screen.getByText('Bob Draft')).toBeInTheDocument();
      const panel = await openFilters();
      for (const name of ['Live', 'Draft']) {
        expect(within(panel).getByRole('button', { name })).toHaveAttribute(
          'aria-pressed',
          'false',
        );
      }
    });

    it('lists the rollup statuses as lifecycle chips and refetches with the chosen one', async () => {
      renderPage();
      const panel = await openFilters();
      expect(within(panel).queryByRole('button', { name: 'Any status' })).toBeNull();
      await userEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({ domain: 'seeker', page: 1, status: 'at_risk' }),
        ),
      );
    });

    it('sends several lifecycle chips as one comma list and counts each', async () => {
      renderPage();
      const panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
      await userEvent.click(within(panel).getByRole('button', { name: 'New' }));
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({ domain: 'seeker', page: 1, status: 'new,at_risk' }),
        ),
      );
      expect(screen.getByRole('button', { name: /^Filters\s*2$/ })).toBeInTheDocument();
      await userEvent.click(within(panel).getByRole('button', { name: 'New' }));
      await userEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.not.objectContaining({ status: expect.anything() }),
        ),
      );
    });

    it('keeps Live and Draft both picked but sends no profile-status filter', async () => {
      nav.resetSearchParams('lifecycle=draft');
      renderPage();
      const panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'Live' }));
      expect(mockReplace).toHaveBeenLastCalledWith('/dashboard?lifecycle=live%2Cdraft', {
        scroll: false,
      });
      for (const name of ['Live', 'Draft']) {
        expect(within(panel).getByRole('button', { name })).toHaveAttribute('aria-pressed', 'true');
      }
      expect(mockUseDashboard.mock.calls.at(-1)?.[0]).not.toHaveProperty('lifecycle');
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
      expect(screen.getByText('Bob Draft')).toBeInTheDocument();
    });

    it('refetches from page one with the joining date range once each day is complete', async () => {
      renderPage();
      const panel = await openFilters();
      fireEvent.change(within(panel).getByLabelText('From'), { target: { value: '0202-11-01' } });
      expect(mockReplace).not.toHaveBeenCalled();
      fireEvent.change(within(panel).getByLabelText('From'), { target: { value: '2026-11-01' } });
      fireEvent.change(within(panel).getByLabelText('To'), { target: { value: '2026-11-30' } });
      expect(within(panel).getByLabelText('From')).toHaveAttribute('max', '2026-11-30');
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({
            domain: 'seeker',
            page: 1,
            joinedOnFrom: '2026-11-01',
            joinedOnTo: '2026-11-30',
          }),
        ),
      );
    });

    it('keeps every filter in the URL, one replace per change, and restores it on a reload', async () => {
      const { unmount } = renderPage();
      const panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'New' }));
      await userEvent.click(within(panel).getByRole('button', { name: 'Active' }));
      await userEvent.click(within(panel).getByRole('button', { name: 'Draft' }));
      fireEvent.change(within(panel).getByLabelText('From'), { target: { value: '2026-11-01' } });
      expect(mockReplace).toHaveBeenCalledTimes(4);
      expect(mockReplace).toHaveBeenLastCalledWith(
        '/dashboard?status=new%2Cactive&lifecycle=draft&joined_from=2026-11-01',
        { scroll: false },
      );
      unmount();
      mockUseDashboard.mockClear();

      renderPage();
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({
            page: 1,
            status: 'new,active',
            lifecycle: 'draft',
            joinedOnFrom: '2026-11-01',
          }),
        ),
      );
      expect(screen.getByRole('button', { name: /^Filters\s*4$/ })).toBeInTheDocument();
      const reopened = await openFilters();
      for (const name of ['New', 'Active', 'Draft']) {
        expect(within(reopened).getByRole('button', { name })).toHaveAttribute(
          'aria-pressed',
          'true',
        );
      }
      expect(within(reopened).getByLabelText('From')).toHaveValue('2026-11-01');
    });

    it('ignores bad filter values in the URL and never sends them', async () => {
      nav.resetSearchParams('status=bogus,new,new&lifecycle=paused&joined_from=2026-02-30');
      renderPage();
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({ domain: 'seeker', status: 'new' }),
        ),
      );
      const last = mockUseDashboard.mock.calls.at(-1)?.[0];
      expect(last).not.toHaveProperty('lifecycle');
      expect(last).not.toHaveProperty('joinedOnFrom');
      expect(screen.getByRole('button', { name: /^Filters\s*1$/ })).toBeInTheDocument();
    });

    it('closes on Escape and a tap outside, keeping what was applied', async () => {
      renderPage();
      let panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
      await userEvent.keyboard('{Escape}');
      expect(screen.queryByRole('dialog')).toBeNull();
      panel = await openFilters();
      expect(within(panel).getByRole('button', { name: 'At Risk' })).toHaveAttribute(
        'aria-pressed',
        'true',
      );
      const backdrop = panel.parentElement?.querySelector('button[aria-hidden="true"]');
      await userEvent.click(backdrop!);
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mockReplace).toHaveBeenCalledTimes(1);
    });

    it('clears every filter at once with Clear all in the panel', async () => {
      nav.resetSearchParams('lifecycle=draft&status=at_risk&joined_from=2026-11-01');
      renderPage();
      expect(screen.getByRole('button', { name: /^Filters\s*3$/ })).toBeInTheDocument();
      const panel = await openFilters();
      await userEvent.click(within(panel).getByRole('button', { name: 'Clear all' }));
      expect(within(panel).getByLabelText('From')).toHaveValue('');
      await waitFor(() => {
        const last = mockUseDashboard.mock.calls.at(-1)?.[0];
        expect(last).not.toHaveProperty('status');
        expect(last).not.toHaveProperty('joinedOnFrom');
      });
      expect(mockReplace).toHaveBeenLastCalledWith('/dashboard', { scroll: false });
    });
  });

  describe('applied filter chips', () => {
    it('shows nothing without a filter', () => {
      renderPage();
      expect(screen.queryByRole('group', { name: 'Applied filters' })).toBeNull();
    });

    it('shows a chip per applied value beside the title; × removes one, Clear all removes all', async () => {
      nav.resetSearchParams('status=new,active&lifecycle=live&joined_from=2026-11-01');
      renderPage();
      const chips = screen.getByRole('group', { name: 'Applied filters' });
      for (const text of ['New', 'Active', 'Live', 'From Nov 1, 2026']) {
        expect(chips).toHaveTextContent(text);
      }
      await userEvent.click(within(chips).getByRole('button', { name: 'Remove New' }));
      expect(mockReplace).toHaveBeenLastCalledWith(
        '/dashboard?status=active&lifecycle=live&joined_from=2026-11-01',
        { scroll: false },
      );
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(
          expect.objectContaining({ page: 1, status: 'active', lifecycle: 'live' }),
        ),
      );
      await userEvent.click(
        within(screen.getByRole('group', { name: 'Applied filters' })).getByRole('button', {
          name: 'Clear all',
        }),
      );
      expect(mockReplace).toHaveBeenLastCalledWith('/dashboard', { scroll: false });
      expect(screen.queryByRole('group', { name: 'Applied filters' })).toBeNull();
    });
  });

  describe('search', () => {
    it('filters visible rows client-side and updates the "matching" summary line', async () => {
      renderPage();
      const search = screen.getByLabelText('Search participants');
      await userEvent.type(search, 'Alice');
      expect(screen.getByText('Alice Seeker')).toBeInTheDocument();
      expect(screen.queryByText('Bob Draft')).not.toBeInTheDocument();
      expect(screen.getByText(/Matching 1 of 2/)).toBeInTheDocument();
    });
  });

  describe('pagination', () => {
    it('renders numbered pages when total exceeds the page size and refetches on click', async () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ totalMatching: 60 }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      const page2 = screen.getByRole('button', { name: '2' });
      await userEvent.click(page2);
      await waitFor(() =>
        expect(mockUseDashboard).toHaveBeenLastCalledWith(expect.objectContaining({ page: 2 })),
      );
    });

    it('hides page buttons entirely on a single page', () => {
      renderPage();
      expect(screen.queryByRole('button', { name: '2' })).not.toBeInTheDocument();
      expect(screen.getByText('Showing 1–2 of 2')).toBeInTheDocument();
    });
  });

  describe('cell popovers (#793 — touch + keyboard access)', () => {
    /** The profile-completion cell for Bob (40%) — the popover repeats the pct. */
    function bobProgressTrigger(): HTMLElement {
      const bar = screen
        .getAllByRole('progressbar')
        .find((el) => el.getAttribute('aria-valuenow') === '40');
      if (!bar?.parentElement) throw new Error('progress cell not found');
      return bar.parentElement;
    }

    it('toggles the popover on tap and closes it when focus moves away', () => {
      renderPage();
      const trigger = bobProgressTrigger();
      expect(screen.getAllByText('40%')).toHaveLength(1);
      fireEvent.click(trigger);
      expect(screen.getAllByText('40%')).toHaveLength(2);
      fireEvent.blur(trigger);
      expect(screen.getAllByText('40%')).toHaveLength(1);
    });

    it('closes an open popover on a second tap and on Escape', () => {
      renderPage();
      const trigger = bobProgressTrigger();
      fireEvent.click(trigger);
      fireEvent.click(trigger);
      expect(screen.getAllByText('40%')).toHaveLength(1);
      fireEvent.click(trigger);
      fireEvent.keyDown(trigger, { key: 'Escape' });
      expect(screen.getAllByText('40%')).toHaveLength(1);
    });

    /**
     * Stubs layout for the clamp/scroll tests: jsdom has no layout, so every
     * rect is zero unless stubbed. `trigger` is the tapped cell's rect (mutable,
     * so a test can "scroll" it); popovers report `popoverWidth`.
     */
    function stubLayout(trigger: HTMLElement, popoverWidth: number) {
      const rect = { left: 0, top: 0, width: 60, height: 12 };
      const toRect = (r: { left: number; top: number; width: number; height: number }) =>
        ({
          ...r,
          x: r.left,
          y: r.top,
          right: r.left + r.width,
          bottom: r.top + r.height,
          toJSON: () => r,
        }) as DOMRect;
      const original = HTMLElement.prototype.getBoundingClientRect;
      const spy = vi
        .spyOn(HTMLElement.prototype, 'getBoundingClientRect')
        .mockImplementation(function (this: HTMLElement) {
          if (this === trigger) return toRect(rect);
          if (this.hasAttribute('data-cell-popover'))
            return toRect({ left: 0, top: 0, width: popoverWidth, height: 40 });
          return original.call(this);
        });
      return { rect, restore: () => spy.mockRestore() };
    }

    function popoverEl(): HTMLElement {
      const el = document.querySelector<HTMLElement>('[data-cell-popover]');
      if (!el) throw new Error('popover not open');
      return el;
    }

    it('clamps a popover opened near the right edge by its measured width', () => {
      renderPage();
      const trigger = bobProgressTrigger();
      const { rect, restore } = stubLayout(trigger, 180);
      const innerWidth = window.innerWidth;
      window.innerWidth = 360;
      try {
        rect.left = 300;
        fireEvent.click(trigger);
        // 360 viewport − 180 measured width − 8px gutter.
        expect(popoverEl().style.left).toBe('172px');
      } finally {
        window.innerWidth = innerWidth;
        restore();
      }
    });

    it('keeps a popover that already fits beside its cell, and off the left edge', () => {
      renderPage();
      const trigger = bobProgressTrigger();
      const { rect, restore } = stubLayout(trigger, 180);
      const innerWidth = window.innerWidth;
      window.innerWidth = 360;
      try {
        rect.left = 40;
        fireEvent.click(trigger);
        expect(popoverEl().style.left).toBe('40px');
        fireEvent.click(trigger);

        // A cell scrolled partly off the left edge still gets the gutter.
        rect.left = -30;
        fireEvent.click(trigger);
        expect(popoverEl().style.left).toBe('8px');
      } finally {
        window.innerWidth = innerWidth;
        restore();
      }
    });

    it('stays open on a scroll event that does not move its cell, closes when it moves', () => {
      renderPage();
      const trigger = bobProgressTrigger();
      const { rect, restore } = stubLayout(trigger, 140);
      try {
        rect.left = 100;
        rect.top = 200;
        fireEvent.click(trigger);
        const scroller = screen.getByRole('table').parentElement as HTMLElement;

        // Layout-driven scroll event, cell unmoved — must not self-close.
        fireEvent.scroll(scroller);
        expect(document.querySelector('[data-cell-popover]')).not.toBeNull();

        // Real sideways scroll moves the cell — close so it never detaches.
        rect.left = 40;
        fireEvent.scroll(scroller);
        expect(document.querySelector('[data-cell-popover]')).toBeNull();
      } finally {
        restore();
      }
    });

    it('makes the cell keyboard-focusable', () => {
      renderPage();
      expect(bobProgressTrigger()).toHaveAttribute('tabindex', '0');
    });
  });

  describe('responsive table (#793)', () => {
    it('freezes the select + identity columns only via the md-gated sticky classes', () => {
      renderPage();
      const headers = within(screen.getByRole('table')).getAllByRole('columnheader');
      expect(headers[0]).toHaveClass('bd-sticky-col');
      expect(headers[1]).toHaveClass('bd-sticky-col', 'bd-sticky-col-2');
      expect(headers[0]?.style.left).toBe('');
      expect(headers[1]?.style.left).toBe('');
    });
  });

  describe('refresh', () => {
    it('shows the "refreshed" hint on a successful forced refresh', async () => {
      renderPage();
      const refreshBtn = screen.getByRole('button', { name: /Refresh dashboard/i });
      await userEvent.click(refreshBtn);
      await waitFor(() =>
        expect(mockDashboardServiceDashboard).toHaveBeenCalledWith(
          expect.objectContaining({ domain: 'seeker', refresh: true }),
        ),
      );
      expect(await screen.findByText('Refreshed just now')).toBeInTheDocument();
    });

    it('shows the refresh-failed hint when the forced refresh call rejects', async () => {
      mockDashboardServiceDashboard.mockRejectedValueOnce(new Error('upstream timeout'));
      renderPage();
      const refreshBtn = screen.getByRole('button', { name: /Refresh dashboard/i });
      await userEvent.click(refreshBtn);
      expect(await screen.findByRole('alert')).toHaveTextContent('Refresh failed');
      expect(screen.queryByText(/upstream timeout/)).not.toBeInTheDocument();
    });

    it('shows the profile type text when the refresh is refused for an unserved type', async () => {
      mockDashboardServiceDashboard.mockRejectedValueOnce(new HttpError(403, 'DOMAIN_NOT_SERVED'));
      renderPage();
      await userEvent.click(screen.getByRole('button', { name: /Refresh dashboard/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(messages.access.domain_not_served);
    });

    it('keeps the raw text of an unreadable refresh reply out of the banner', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      mockDashboardServiceDashboard.mockRejectedValueOnce(
        new ResponseShapeError('/api/dashboard/items', []),
      );
      renderPage();
      await userEvent.click(screen.getByRole('button', { name: /Refresh dashboard/i }));
      expect(await screen.findByRole('alert')).toHaveTextContent(
        messages.dashboard.state.refreshUnreadable,
      );
    });
  });

  describe('bulk selection + actions', () => {
    it('selects a row, runs the bulk export action, and shows the success notice', async () => {
      renderPage();
      const rows = screen.getAllByRole('row');
      const aliceRow = rows.find((r) => within(r).queryByText('Alice Seeker'));
      expect(aliceRow).toBeDefined();
      const checkbox = within(aliceRow!).getByRole('checkbox');
      await userEvent.click(checkbox);

      expect(screen.getByText('1 selected')).toBeInTheDocument();
      const exportBtn = screen.getByRole('button', { name: 'Export selected CSV' });
      await userEvent.click(exportBtn);

      await waitFor(() => expect(runExportSelected).toHaveBeenCalledTimes(1));
      expect(await screen.findByText('1 processed')).toBeInTheDocument();
      const [selectedRows] = runExportSelected.mock.calls[0]!;
      expect((selectedRows as { name: string }[])[0]?.name).toBe('Alice Seeker');
    });

    it('shows the failure notice when the bulk action rejects', async () => {
      runExportSelected.mockRejectedValueOnce(new Error('export failed'));
      renderPage();
      const rows = screen.getAllByRole('row');
      const aliceRow = rows.find((r) => within(r).queryByText('Alice Seeker'));
      await userEvent.click(within(aliceRow!).getByRole('checkbox'));
      await userEvent.click(screen.getByRole('button', { name: 'Export selected CSV' }));
      expect(await screen.findByText('export failed')).toBeInTheDocument();
    });

    it('clears the selection via the bulk bar clear control', async () => {
      renderPage();
      const rows = screen.getAllByRole('row');
      const aliceRow = rows.find((r) => within(r).queryByText('Alice Seeker'));
      await userEvent.click(within(aliceRow!).getByRole('checkbox'));
      expect(screen.getByText('1 selected')).toBeInTheDocument();
      await userEvent.click(screen.getByText('Clear selection'));
      expect(screen.queryByText('1 selected')).not.toBeInTheDocument();
    });

    it('offers "select all matching" when the whole page is selected and more rows exist', async () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ totalMatching: 5 }),
        isLoading: false,
        isError: false,
      });
      // The "select all matching" banner triggers one batched fetch
      // (`onSelectAllMatching` -> `dashboardService.dashboard`) for every
      // matching row, independent of what's on the current page.
      const allFiveItems = Array.from({ length: 5 }, (_, i) =>
        rawItem({ profile_item_id: `all-${i}`, name: `Matching ${i}` }),
      );
      mockDashboardServiceDashboard.mockResolvedValueOnce(
        dashboardPageFixture({ items: allFiveItems, totalMatching: 5 }),
      );
      renderPage();
      const headerCheckbox = screen.getByLabelText('Select all rows on this page');
      await userEvent.click(headerCheckbox);
      expect(screen.getByText('All 2 on this page are selected.')).toBeInTheDocument();

      const selectAllBtn = screen.getByRole('button', { name: 'Select all 5 matching' });
      await userEvent.click(selectAllBtn);
      expect(await screen.findByText('All 5 matching are selected.')).toBeInTheDocument();
      expect(mockDashboardServiceDashboard).toHaveBeenCalled();
    });
  });

  // #627: the "select all N matching" batched fetch sizes its `limit` from
  // `total_matching`, which is now the lifecycle-narrowed count. It must forward
  // the active lifecycle too — otherwise it pulls N *unfiltered* rows and the
  // client-side lifecycle filter drops almost all of them, so the operator
  // selects nearly nothing. These guard that fetch stays in sync with the list.
  describe('#627 — lifecycle-aware "select all matching"', () => {
    it('forwards the active lifecycle filter to the batched select-all fetch', async () => {
      nav.resetSearchParams('lifecycle=draft');
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ totalMatching: 5 }),
        isLoading: false,
        isError: false,
      });
      // The batched fetch returns the full draft set (5 rows). They must be
      // `draft` so they survive the client-side filter the fetch feeds into.
      const draftItems = Array.from({ length: 5 }, (_, i) =>
        rawItem({
          profile_item_id: `draft-${i}`,
          name: `Draft ${i}`,
          lifecycle_status: 'draft',
          profile_status: 'new',
          profile_completion_pct: 40,
        }),
      );
      mockDashboardServiceDashboard.mockResolvedValueOnce(
        dashboardPageFixture({ items: draftItems, totalMatching: 5 }),
      );
      renderPage();

      // Only the draft row is visible under the filter (Alice is live).
      expect(screen.queryByText('Alice Seeker')).not.toBeInTheDocument();
      expect(screen.getByText('Bob Draft')).toBeInTheDocument();

      await userEvent.click(screen.getByLabelText('Select all rows on this page'));
      await userEvent.click(screen.getByRole('button', { name: 'Select all 5 matching' }));

      await waitFor(() =>
        expect(mockDashboardServiceDashboard).toHaveBeenCalledWith(
          expect.objectContaining({ domain: 'seeker', limit: 5, lifecycle: 'draft' }),
        ),
      );
      expect(await screen.findByText('All 5 matching are selected.')).toBeInTheDocument();
    });

    it('omits lifecycle from the select-all fetch when the filter is "all"', async () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({ totalMatching: 5 }),
        isLoading: false,
        isError: false,
      });
      mockDashboardServiceDashboard.mockResolvedValueOnce(
        dashboardPageFixture({ totalMatching: 5 }),
      );
      renderPage();

      await userEvent.click(screen.getByLabelText('Select all rows on this page'));
      await userEvent.click(screen.getByRole('button', { name: 'Select all 5 matching' }));

      await waitFor(() => expect(mockDashboardServiceDashboard).toHaveBeenCalled());
      const arg = mockDashboardServiceDashboard.mock.calls.at(-1)?.[0];
      expect(arg).toMatchObject({ domain: 'seeker', limit: 5 });
      expect(arg).not.toHaveProperty('lifecycle');
    });
  });

  describe('verification', () => {
    const pendingBlock = {
      status: 'pending',
      can_verify: true,
      changed_fields: [],
      fields_to_check_again: [],
      required_verified: 1,
      has_check_again: false,
      needs_review: true,
      verified_fields: ['name'],
      verified_at: null,
      verified_by: null,
    };
    const verifiedBlock = {
      ...pendingBlock,
      status: 'verified',
      fields_to_check_again: ['skills'],
      required_verified: 3,
      verified_fields: ['name', 'phone', 'dob'],
      verified_at: '2026-12-01T00:00:00.000Z',
      verified_by: 'org-1',
    };
    const withRequired = (required_fields: string[]) => ({
      data: {
        ...CFG_FIXTURE,
        domains: [
          {
            id: 'seeker',
            label: 'Seekers',
            plural_label: 'Seekers',
            item_type: 'profile_1.0',
            verification: {
              enabled: true,
              bulk_upload_confirmation: 'optional',
              field_labels: {},
              required_fields,
            },
          },
        ],
      },
    });

    beforeEach(() => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          rollup: { verification: { needs_review: 4, verified: 9 } },
          items: [
            rawItem({ profile_item_id: 'p1', name: 'Alice Seeker', verification: verifiedBlock }),
            rawItem({ profile_item_id: 'p2', name: 'Bob Draft', verification: pendingBlock }),
          ],
        }),
        isLoading: false,
        isError: false,
      });
      mockVerificationScreen.mockReturnValue(new Promise(() => {}));
    });

    const rowOf = (name: string) => screen.getByText(name).closest('tr')!;

    it('shows nothing about verification when the domain has it off', () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture(),
        isLoading: false,
        isError: false,
      });
      renderPage();
      expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull();
      expect(screen.queryByText('Needs Review (4)')).toBeNull();
    });

    it('shows the tabs, the column and each row state', () => {
      renderPage();
      expect(screen.getByText('Needs Review (4)')).toBeInTheDocument();
      expect(screen.getByText('Verified (9)')).toBeInTheDocument();
      expect(screen.getByRole('columnheader', { name: 'Verification' })).toBeInTheDocument();
      expect(within(rowOf('Alice Seeker')).getAllByText('Verified')).not.toHaveLength(0);
      expect(within(rowOf('Alice Seeker')).getAllByText('New detail to check')).not.toHaveLength(0);
      expect(within(rowOf('Bob Draft')).getAllByText('Pending verification')).not.toHaveLength(0);
      expect(within(rowOf('Bob Draft')).getAllByText('To check')).not.toHaveLength(0);
    });

    it('shows "N of M verified" on Pending rows only, M from the config', () => {
      mockUseAggregatorConfig.mockReturnValue(withRequired(['name', 'phone', 'dob', 'email']));
      renderPage();
      expect(within(rowOf('Bob Draft')).getAllByText('1 of 4 verified')).not.toHaveLength(0);
      expect(within(rowOf('Alice Seeker')).queryByText(/of 4 verified/)).toBeNull();
    });

    it('asks the API for the picked tab from page one', async () => {
      renderPage();
      await userEvent.click(screen.getByText('Needs Review (4)'));
      const arg = mockUseDashboard.mock.calls.at(-1)?.[0];
      expect(arg).toMatchObject({ domain: 'seeker', page: 1, verification: 'needs_review' });
      await userEvent.click(screen.getByText('All'));
      expect(mockUseDashboard.mock.calls.at(-1)?.[0]).not.toHaveProperty('verification');
    });

    it('opens the popup for the one selected profile', async () => {
      renderPage();
      const verify = screen.getByRole('button', { name: 'Verify' });
      expect(verify).toHaveAttribute('aria-disabled', 'true');
      await userEvent.click(within(rowOf('Bob Draft')).getByRole('checkbox'));
      expect(verify).toHaveAttribute('aria-disabled', 'false');
      await userEvent.click(verify);
      expect(screen.getByRole('dialog', { name: 'Bob Draft' })).toBeInTheDocument();
      expect(mockVerificationScreen).toHaveBeenCalledWith('p2');
      await userEvent.click(screen.getAllByRole('button', { name: 'Close' })[0]!);
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('tells the coordinator a draft must go live, without opening the popup', async () => {
      const draftText = 'This profile is still a draft. It can be verified once it is live.';
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          rollup: { verification: { needs_review: 1, verified: 0 } },
          items: [
            rawItem({
              profile_item_id: 'p2',
              name: 'Bob Draft',
              lifecycle_status: 'draft',
              verification: { ...pendingBlock, can_verify: false },
            }),
          ],
        }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      await userEvent.click(within(rowOf('Bob Draft')).getByRole('checkbox'));
      await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
      expect(screen.getByText(draftText)).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(mockVerify).not.toHaveBeenCalled();
    });

    it('blocks Verify from the latest row data, not the row as it was when ticked', async () => {
      const { rerenderPage } = renderPage();
      await userEvent.click(within(rowOf('Bob Draft')).getByRole('checkbox'));
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          rollup: { verification: { needs_review: 3, verified: 10 } },
          items: [
            rawItem({ profile_item_id: 'p1', name: 'Alice Seeker', verification: verifiedBlock }),
            rawItem({
              profile_item_id: 'p2',
              name: 'Bob Draft',
              lifecycle_status: 'draft',
              verification: pendingBlock,
            }),
          ],
        }),
        isLoading: false,
        isError: false,
      });
      rerenderPage();
      await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
      expect(
        screen.getByText('This profile is still a draft. It can be verified once it is live.'),
      ).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
    });

    it('reads Verify for a Verified profile in the All tab and Revoke in the Verified tab', async () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          rollup: { verification: { needs_review: 0, verified: 1 } },
          items: [
            rawItem({
              profile_item_id: 'p1',
              name: 'Alice Seeker',
              verification: { ...verifiedBlock, needs_review: false, fields_to_check_again: [] },
            }),
          ],
        }),
        isLoading: false,
        isError: false,
      });
      renderPage();
      await userEvent.click(within(rowOf('Alice Seeker')).getByRole('checkbox'));
      expect(screen.queryByRole('button', { name: 'Revoke' })).toBeNull();
      await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
      const dialog = screen.getByRole('dialog', { name: 'Alice Seeker' });
      await userEvent.click(within(dialog).getAllByRole('button', { name: 'Close' })[0]!);
      await userEvent.click(screen.getByRole('button', { name: /^Verified \(/ }));
      expect(screen.getByRole('button', { name: 'Revoke' })).toBeInTheDocument();
      expect(screen.queryByRole('button', { name: 'Verify' })).toBeNull();
    });

    it('closes the popup, shows the toast and clears the selection after a save', async () => {
      mockVerificationScreen.mockResolvedValue({
        item_id: 'p2',
        values: { name: 'Bob Draft' },
        status: 'pending',
        required: ['name'],
        optional: [],
        missing_required: [],
        changed_fields: [],
        fields_to_check_again: [],
        verified_by: null,
        verified_by_name: null,
        verified_at: null,
        review_version: 'rv-1',
        fields: { name: { state: 'not_checked', required: true } },
        needs_review: true,
        required_verified: 0,
        required_total: 1,
        signed_at: null,
      });
      mockVerify.mockResolvedValue({
        status: 'verified',
        verified_at: '2026-12-10T10:00:00Z',
        signed: true,
        signed_at: '2026-12-10T10:00:00Z',
        verified_fields: ['name'],
      });
      renderPage();
      await userEvent.click(within(rowOf('Bob Draft')).getByRole('checkbox'));
      await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
      const dialog = screen.getByRole('dialog', { name: 'Bob Draft' });
      await userEvent.click(
        await within(dialog).findByRole('button', { name: 'Tick all filled details' }),
      );
      await userEvent.click(within(dialog).getByRole('button', { name: 'Verify 1 detail' }));
      expect(await screen.findByText('Bob Draft is now Verified.')).toBeInTheDocument();
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(screen.queryByText('1 selected')).toBeNull();
      expect(within(rowOf('Bob Draft')).getByRole('checkbox')).not.toBeChecked();
    });

    it('opens the popup from a row click or the name, without touching the selection', async () => {
      renderPage();
      await userEvent.click(within(rowOf('Alice Seeker')).getByRole('checkbox'));
      expect(screen.queryByRole('dialog')).toBeNull();
      await userEvent.click(within(rowOf('Bob Draft')).getAllByRole('cell')[2]!);
      expect(screen.getByRole('dialog', { name: 'Bob Draft' })).toBeInTheDocument();
      await userEvent.keyboard('{Escape}');
      expect(within(rowOf('Alice Seeker')).getByRole('checkbox')).toBeChecked();
      expect(within(rowOf('Bob Draft')).getByRole('checkbox')).not.toBeChecked();

      expect(rowOf('Bob Draft')).toHaveClass('cursor-pointer');
      const name = within(rowOf('Bob Draft')).getByRole('button', { name: 'Bob Draft' });
      name.focus();
      await userEvent.keyboard('{Enter}');
      expect(screen.getByRole('dialog', { name: 'Bob Draft' })).toBeInTheDocument();
    });

    it('opens a row in Revoke mode in the Verified tab and keeps the selection after a save', async () => {
      mockUseDashboard.mockReturnValue({
        data: dashboardPageFixture({
          rollup: { verification: { needs_review: 0, verified: 1 } },
          items: [
            rawItem({
              profile_item_id: 'p1',
              name: 'Alice Seeker',
              verification: { ...verifiedBlock, needs_review: false, fields_to_check_again: [] },
            }),
            rawItem({ profile_item_id: 'p9', name: 'Zed Other' }),
          ],
        }),
        isLoading: false,
        isError: false,
      });
      mockVerificationScreen.mockResolvedValue({
        item_id: 'p1',
        values: { name: 'Alice Seeker' },
        status: 'verified',
        required: ['name'],
        optional: [],
        missing_required: [],
        changed_fields: [],
        fields_to_check_again: [],
        verified_by: 'org-1',
        verified_by_name: 'Org',
        verified_at: '2026-12-01T00:00:00Z',
        review_version: 'rv-1',
        fields: { name: { state: 'verified', required: true } },
        needs_review: false,
        required_verified: 1,
        required_total: 1,
        signed_at: null,
      });
      mockVerify.mockResolvedValue({
        status: 'pending',
        verified_at: null,
        signed: false,
        signed_at: null,
        verified_fields: [],
      });
      renderPage();
      await userEvent.click(screen.getByRole('button', { name: /^Verified \(/ }));
      await userEvent.click(within(rowOf('Zed Other')).getByRole('checkbox'));
      await userEvent.click(within(rowOf('Alice Seeker')).getAllByRole('cell')[2]!);
      const dialog = screen.getByRole('dialog', { name: 'Alice Seeker' });
      await within(dialog).findByText('To take a tick off, use Remove tick next to the detail.');
      expect(within(dialog).getByRole('button', { name: 'Revoke' })).toHaveClass('text-rose-600');
      await userEvent.click(within(dialog).getByRole('button', { name: /^Remove tick from / }));
      await userEvent.click(within(dialog).getByRole('button', { name: /^Save: remove 1/ }));
      await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
      expect(within(rowOf('Zed Other')).getByRole('checkbox')).toBeChecked();
    });

    it("names the profile type in the popup with the domain's singular label", async () => {
      mockUseAggregatorConfig.mockReturnValue({
        data: {
          ...CFG_FIXTURE,
          domains: [
            {
              id: 'seeker',
              label: 'Seekers',
              plural_label: 'Seekers',
              singular_label: 'Job Seeker',
              item_type: 'profile_1.0',
            },
          ],
        },
      });
      renderPage();
      await userEvent.click(within(rowOf('Alice Seeker')).getByRole('checkbox'));
      await userEvent.click(screen.getByRole('button', { name: 'Verify' }));
      const dialog = screen.getByRole('dialog', { name: 'Alice Seeker' });
      expect(within(dialog).getByText('Job Seeker')).toBeInTheDocument();
    });
  });
});
