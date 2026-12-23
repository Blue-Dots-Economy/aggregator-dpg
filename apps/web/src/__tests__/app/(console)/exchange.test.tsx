/**
 * Server Component tests: `(console)/console/exchange/**`: the guard each page
 * runs, and what each page shows.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import type { ReactElement, ReactNode } from 'react';
import messages from '@/i18n/messages/en.json';

vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/features.server', () => ({ exchangeEnabled: vi.fn() }));
vi.mock('@/lib/console-api.server', () => ({ consoleRead: vi.fn() }));
vi.mock('next-intl/server', async () => {
  const { createTranslator, createFormatter } = await import('next-intl');
  const en = (await import('@/i18n/messages/en.json')).default;
  return {
    getTranslations: vi.fn(async (ns: string) =>
      createTranslator({ locale: 'en', messages: en, namespace: ns as never }),
    ),
    getFormatter: vi.fn(async () => createFormatter({ locale: 'en', timeZone: 'UTC' })),
  };
});
vi.mock('@/components/shell/Topbar', () => ({
  Topbar: ({
    title,
    subtitle,
    right,
  }: {
    title: ReactNode;
    subtitle?: ReactNode;
    right?: ReactNode;
  }) => (
    <header>
      <h1>{title}</h1>
      <div>{subtitle}</div>
      {right}
    </header>
  ),
}));
vi.mock('next/navigation', () => ({
  notFound: vi.fn(() => {
    throw new Error('NOT_FOUND');
  }),
  useRouter: () => ({ refresh: vi.fn(), push: vi.fn() }),
}));

import ExchangesPage from '@/app/(console)/console/exchange/page';
import ConnectPage from '@/app/(console)/console/exchange/connect/page';
import RequestsPage from '@/app/(console)/console/exchange/requests/page';
import DetailPage from '@/app/(console)/console/exchange/[id]/page';
import { getConsoleActor } from '@/lib/console-actor';
import { exchangeEnabled } from '@/lib/features.server';
import { consoleRead } from '@/lib/console-api.server';

const PACK_A = 'https://b.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/';
const PACK_B = 'https://b.example.org/schemas/blue_dot/jobs/job_seeker/1.0.0/';
const RID = '0f8fad5b-d9cb-469f-a165-70867728950e';

const actor = (capabilities: string[] | null) =>
  ({
    ok: true,
    me: { kind: 'admin', capabilities, orgs: [], is_network_admin: true, user: {} },
  }) as unknown as Awaited<ReturnType<typeof getConsoleActor>>;

const show = (el: ReactElement) =>
  render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      {el}
    </NextIntlClientProvider>,
  );

const exchange = {
  id: 'b.example.org',
  name: 'Exchange B',
  status: 'active',
  source: [PACK_A],
  requester: [PACK_B],
  schemaMappings: [
    { schemaPack: PACK_A, mapTo: 'https://a.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/' },
  ],
  descriptorRevision: 5,
  keyFingerprint: 'AB:CD',
};

const request = (over: Record<string, unknown>) => ({
  requestId: RID,
  peer: 'c.example.org',
  direction: 'outgoing',
  state: 'pending',
  schemaPacks: [PACK_A, PACK_B],
  grantedPacks: [],
  mappings: [],
  issuedAt: '2026-12-22T10:00:00Z',
  expiresAt: '2026-12-29T10:00:00Z',
  ...over,
});

const pages: Array<[string, () => Promise<ReactElement>]> = [
  ['list', () => ExchangesPage()],
  ['connect', () => ConnectPage()],
  ['requests', () => RequestsPage()],
  ['detail', () => DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) })],
];

describe('Exchange pages guard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  it.each(pages)('%s is not found without the capability, and reads nothing', async (_n, page) => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['org.manage']));
    await expect(page()).rejects.toThrow('NOT_FOUND');
    expect(consoleRead).not.toHaveBeenCalled();
  });

  it.each(pages)('%s is not found when the Exchange feature is off', async (_n, page) => {
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
    await expect(page()).rejects.toThrow('NOT_FOUND');
    expect(consoleRead).not.toHaveBeenCalled();
  });

  it.each(pages)('%s is not found when there is no console actor', async (_n, page) => {
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: false, reason: 'no_session' });
    await expect(page()).rejects.toThrow('NOT_FOUND');
  });
});

describe('Exchanges list page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  it('lists each exchange with its status, packs both ways and an Open link', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      exchange,
      {
        ...exchange,
        id: 'c.example.org',
        name: 'C',
        status: 'suspended',
        source: [],
        requester: [],
      },
    ]);
    show(await ExchangesPage());
    expect(consoleRead).toHaveBeenCalledWith('/v1/exchange/exchanges', expect.anything());
    const rows = screen.getAllByRole('row');
    expect(rows).toHaveLength(3);
    const first = within(rows[1]!);
    expect(first.getByText('Exchange B')).toBeInTheDocument();
    expect(first.getByText('b.example.org')).toBeInTheDocument();
    expect(first.getByTestId('exchange-state')).toHaveTextContent('Active');
    expect(first.getByTitle(PACK_A)).toHaveTextContent('blue_dot/jobs/job_posting');
    expect(first.getByTitle(PACK_B)).toHaveTextContent('blue_dot/jobs/job_seeker');
    expect(first.getByRole('link', { name: 'Open Exchange B' })).toHaveAttribute(
      'href',
      '/console/exchange/b.example.org',
    );
    expect(within(rows[2]!).getByTestId('exchange-state')).toHaveTextContent('Suspended');
    expect(within(rows[2]!).getAllByText('None')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Connect' })).toHaveAttribute(
      'href',
      '/console/exchange/connect',
    );
  });

  it('shows the empty state', async () => {
    vi.mocked(consoleRead).mockResolvedValue([]);
    show(await ExchangesPage());
    expect(
      screen.getByText('No other exchange is connected. Use Connect to add one.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('lets everyone in when access control is off', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(null));
    vi.mocked(consoleRead).mockResolvedValue([]);
    await expect(ExchangesPage()).resolves.toBeTruthy();
  });
});

describe('Connect page', () => {
  it('shows the form to an operator', async () => {
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
    show(await ConnectPage());
    expect(screen.getByLabelText('Exchange id')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /All exchanges/ })).toHaveAttribute(
      'href',
      '/console/exchange',
    );
  });
});

describe('Requests page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  it('puts incoming pending requests in the approval list and all in the table', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      request({ direction: 'incoming', peer: 'in.example.org' }),
      request({ requestId: 'x2', peer: 'out.example.org' }),
    ]);
    show(await RequestsPage());
    expect(consoleRead).toHaveBeenCalledWith('/v1/exchange/requests', expect.anything());
    expect(screen.getByText('From in.example.org')).toBeInTheDocument();
    expect(screen.queryByText('From out.example.org')).toBeNull();
    expect(screen.getAllByRole('row')).toHaveLength(3);
  });

  it('shows empty states', async () => {
    vi.mocked(consoleRead).mockResolvedValue([]);
    show(await RequestsPage());
    expect(screen.getByText('Nothing is waiting for your approval.')).toBeInTheDocument();
    expect(screen.getByText('No requests yet.')).toBeInTheDocument();
  });

  it('shows granted packs, delivery and Resend where it applies', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      request({
        requestId: 'r-delivered',
        peer: 'ok.example.org',
        deliveredAt: '2026-12-22T10:01:00Z',
      }),
      request({
        requestId: 'r-error',
        peer: 'err.example.org',
        deliveryError: 'connection refused',
      }),
      request({ requestId: 'r-undelivered', peer: 'new.example.org' }),
      request({
        requestId: 'r-granted',
        direction: 'incoming',
        state: 'granted',
        peer: 'g.example.org',
        grantedPacks: [PACK_A],
        deliveredAt: 't',
      }),
      request({
        requestId: 'r-denied',
        direction: 'incoming',
        state: 'denied',
        peer: 'd.example.org',
        deliveryError: 'timeout',
      }),
      request({ requestId: 'r-expired', state: 'expired', peer: 'old.example.org' }),
    ]);
    show(await RequestsPage());
    const row = (name: string) => within(screen.getByText(name).closest('tr')!);
    expect(row('ok.example.org').getByText('Delivered')).toBeInTheDocument();
    expect(row('ok.example.org').queryByRole('button')).toBeNull();
    expect(row('err.example.org').getByText('connection refused')).toBeInTheDocument();
    expect(row('err.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('new.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('g.example.org').queryByRole('button')).toBeNull();
    expect(row('g.example.org').getByTitle(PACK_A)).toBeInTheDocument();
    expect(row('g.example.org').queryByTitle(PACK_B)).toBeNull();
    expect(row('g.example.org').getByText('Received')).toBeInTheDocument();
    expect(row('d.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('old.example.org').queryByRole('button')).toBeNull();
    expect(row('old.example.org').getByText('Sent')).toBeInTheDocument();
    expect(row('old.example.org').getByTestId('exchange-state')).toHaveTextContent('Expired');
    expect(row('old.example.org').getByText(/Dec 22, 2026/)).toBeInTheDocument();
  });
});

describe('Exchange detail page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  const event = (over: Record<string, unknown>) => ({
    exchangeId: 'b.example.org',
    action: 'suspend',
    actor: 'admin@a.org',
    result: 'ok',
    time: '2026-12-22T10:00:00Z',
    ...over,
  });

  const load = (events: unknown[]) =>
    vi
      .mocked(consoleRead)
      .mockImplementation((async (path: string) =>
        path.includes('/events') ? events : exchange) as never);

  it('reads the exchange and its events by id, and shows the facts and mappings', async () => {
    load([]);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    expect(consoleRead).toHaveBeenCalledWith(
      '/v1/exchange/exchanges/b.example.org',
      expect.anything(),
    );
    expect(consoleRead).toHaveBeenCalledWith(
      '/v1/exchange/events?exchangeId=b.example.org',
      expect.anything(),
    );
    expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent('Exchange B');
    expect(screen.getByText('AB:CD')).toBeInTheDocument();
    expect(screen.getByText('5')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Change mappings' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Suspend' })).toBeInTheDocument();
    expect(screen.getByText('Nothing has happened yet.')).toBeInTheDocument();
  });

  it('reads an encoded id', async () => {
    load([]);
    await DetailPage({ params: Promise.resolve({ id: 'b.example.org%3A8443' }) });
    expect(consoleRead).toHaveBeenCalledWith(
      '/v1/exchange/exchanges/b.example.org%3A8443',
      expect.anything(),
    );
  });

  it('is not found for a malformed id, without reading', async () => {
    await expect(DetailPage({ params: Promise.resolve({ id: '..%2Fx' }) })).rejects.toThrow(
      'NOT_FOUND',
    );
    await expect(DetailPage({ params: Promise.resolve({ id: '%E0%A4%A' }) })).rejects.toThrow(
      'NOT_FOUND',
    );
    expect(consoleRead).not.toHaveBeenCalled();
  });

  it('shows the history with the actor, or the peer with its id, and the error', async () => {
    load([
      event({
        action: 'request_received',
        actor: 'peer',
        statusBefore: 'absent',
        statusAfter: 'active',
      }),
      event({
        time: '2026-12-22T11:00:00Z',
        action: 'resume',
        result: 'failed',
        error: 'peer unreachable',
      }),
    ]);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    const history = screen.getAllByRole('table')[1]!;
    const rows = within(history).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(2);
    expect(within(rows[0]!).getByText('request received')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('b.example.org (message)')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('absent → active')).toBeInTheDocument();
    expect(within(rows[0]!).getByText('ok')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('admin@a.org')).toBeInTheDocument();
    expect(within(rows[1]!).getByText('peer unreachable')).toBeInTheDocument();
  });

  it('shows Resume, not Suspend, for a suspended exchange', async () => {
    vi.mocked(consoleRead).mockImplementation((async (path: string) =>
      path.includes('/events')
        ? []
        : {
            ...exchange,
            status: 'suspended',
            keyFingerprint: undefined,
            descriptorRevision: undefined,
          }) as never);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    expect(screen.getByRole('button', { name: 'Resume' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
  });
});
