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
vi.mock('@/lib/console-api.server', () => ({
  consoleRead: vi.fn(),
  consoleReadOptional: vi.fn(),
}));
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
import { consoleRead, consoleReadOptional } from '@/lib/console-api.server';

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
  schemaChecks: [],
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
    expect(consoleReadOptional).not.toHaveBeenCalled();
  });

  it.each(pages)('%s is not found when the Exchange feature is off', async (_n, page) => {
    vi.mocked(exchangeEnabled).mockResolvedValue(false);
    await expect(page()).rejects.toThrow('NOT_FOUND');
    expect(consoleRead).not.toHaveBeenCalled();
    expect(consoleReadOptional).not.toHaveBeenCalled();
  });

  it.each(pages)('%s is not found when there is no console actor', async (_n, page) => {
    vi.mocked(getConsoleActor).mockResolvedValue({ ok: false, reason: 'no_session' });
    await expect(page()).rejects.toThrow('NOT_FOUND');
  });
});

describe('Exchanges list page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(consoleReadOptional).mockResolvedValue(null);
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  it('shows each exchange as a card: status, what we copy, what they copy, an Open link', async () => {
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
    expect(screen.queryByRole('table')).toBeNull();
    const cards = screen.getAllByRole('article');
    expect(cards).toHaveLength(2);
    const first = within(cards[0]!);
    expect(first.getByText('Exchange B')).toBeInTheDocument();
    expect(first.getByText('b.example.org')).toBeInTheDocument();
    expect(first.getByTestId('exchange-state')).toHaveTextContent('Active');
    expect(first.getByText('We copy')).toBeInTheDocument();
    expect(first.getByText('They copy')).toBeInTheDocument();
    expect(first.getByTitle(PACK_A)).toHaveTextContent('Jobs · Job posting 1.0.0');
    expect(first.getByTitle(PACK_B)).toHaveTextContent('Jobs · Job seeker 1.0.0');
    expect(first.getByRole('link', { name: 'Open Exchange B' })).toHaveAttribute(
      'href',
      '/console/exchange/b.example.org',
    );
    const second = within(cards[1]!);
    expect(second.getByTestId('exchange-state')).toHaveTextContent('Suspended');
    expect(second.getAllByText('Nothing yet')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Connect' })).toHaveAttribute(
      'href',
      '/console/exchange/connect',
    );
  });

  it('shows a friendly empty state with the Connect call to action', async () => {
    vi.mocked(consoleRead).mockResolvedValue([]);
    show(await ExchangesPage());
    expect(screen.getByRole('heading', { name: 'No exchanges connected yet' })).toBeInTheDocument();
    expect(
      screen.getByText('No other exchange is connected. Use Connect to add one.'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByRole('article')).toBeNull();
    for (const link of screen.getAllByRole('link', { name: 'Connect' })) {
      expect(link).toHaveAttribute('href', '/console/exchange/connect');
    }
    expect(screen.getAllByRole('link', { name: 'Connect' })).toHaveLength(2);
  });

  it('lets everyone in when access control is off', async () => {
    vi.mocked(getConsoleActor).mockResolvedValue(actor(null));
    vi.mocked(consoleRead).mockResolvedValue([]);
    await expect(ExchangesPage()).resolves.toBeTruthy();
  });
});

const self = (over: Record<string, unknown> = {}) => ({
  id: 'a.example.org',
  name: 'Exchange A',
  registered: false,
  published: false,
  schemaPacks: [],
  ...over,
});

describe('This exchange panel on the list page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
    vi.mocked(consoleRead).mockResolvedValue([]);
  });

  it('reads self optionally and shows "Not registered", with Connect disabled and a note', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(self());
    show(await ExchangesPage());
    expect(consoleReadOptional).toHaveBeenCalledWith('/v1/exchange/self', expect.anything());
    expect(screen.getByRole('heading', { name: 'This exchange' })).toBeInTheDocument();
    expect(screen.getByText('Exchange A')).toBeInTheDocument();
    expect(screen.getByText('a.example.org')).toBeInTheDocument();
    expect(screen.getByTestId('self-state')).toHaveTextContent('Not registered');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
    expect(screen.queryByRole('link', { name: 'Connect' })).toBeNull();
    expect(screen.getAllByRole('note')[0]).toHaveTextContent(
      'Publish this exchange before you connect to another one.',
    );
  });

  it('shows "Registered, not published" and keeps Connect disabled', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(self({ registered: true }));
    show(await ExchangesPage());
    expect(screen.getByTestId('self-state')).toHaveTextContent('Registered, not published');
    expect(screen.getByRole('button', { name: 'Connect' })).toBeDisabled();
  });

  it('shows the revision, issued time, fingerprint, short packs and TTL once published', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(
      self({
        registered: true,
        published: true,
        revision: 4,
        issuedAt: '2026-12-22T10:00:00Z',
        keyFingerprint: 'AB:CD:EF',
        projectionTtl: 3600,
        schemaPacks: [PACK_A],
      }),
    );
    show(await ExchangesPage());
    expect(screen.getByTestId('self-state')).toHaveTextContent('Published · revision 4');
    expect(screen.getByText(/Issued .*Dec 22, 2026/)).toBeInTheDocument();
    expect(screen.getByText('AB:CD:EF')).toBeInTheDocument();
    expect(screen.getByTitle(PACK_A)).toHaveTextContent('Jobs · Job posting 1.0.0');
    expect(screen.getByText('1 hour (3,600 s)')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Connect' })[0]).toHaveAttribute(
      'href',
      '/console/exchange/connect',
    );
    expect(screen.queryByRole('note')).toBeNull();
  });

  it('hides the panel and does not block Connect when self is not available', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(null);
    show(await ExchangesPage());
    expect(screen.queryByRole('heading', { name: 'This exchange' })).toBeNull();
    expect(screen.getAllByRole('link', { name: 'Connect' }).length).toBeGreaterThan(0);
  });
});

describe('Connect page', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(exchangeEnabled).mockResolvedValue(true);
    vi.mocked(getConsoleActor).mockResolvedValue(actor(['exchange.operate']));
  });

  it('shows the form to an operator once this exchange is published', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(self({ registered: true, published: true }));
    show(await ConnectPage());
    expect(screen.getByLabelText('Exchange id')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /All exchanges/ })).toHaveAttribute(
      'href',
      '/console/exchange',
    );
  });

  it('shows the note, not the form, until this exchange is published', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(self({ registered: true }));
    show(await ConnectPage());
    expect(screen.queryByLabelText('Exchange id')).toBeNull();
    expect(screen.getByRole('note')).toHaveTextContent(
      'Publish this exchange before you connect to another one.',
    );
  });

  it('shows the form when publishing is not configured', async () => {
    vi.mocked(consoleReadOptional).mockResolvedValue(null);
    show(await ConnectPage());
    expect(screen.getByLabelText('Exchange id')).toBeInTheDocument();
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
    expect(screen.getAllByRole('article')).toHaveLength(3);
    expect(screen.queryByRole('table')).toBeNull();
  });

  it('shows empty states', async () => {
    vi.mocked(consoleRead).mockResolvedValue([]);
    show(await RequestsPage());
    expect(screen.getByText('Nothing is waiting for your approval.')).toBeInTheDocument();
    expect(screen.getByText('No requests yet.')).toBeInTheDocument();
  });

  it('offers Edit mappings and Withdraw on our pending requests only', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      request({ requestId: 'r-out', peer: 'out.example.org' }),
      request({
        requestId: 'r-in',
        peer: 'in.example.org',
        direction: 'incoming',
        state: 'granted',
      }),
      request({
        requestId: 'r-gone',
        peer: 'gone.example.org',
        state: 'withdrawn',
        deliveredAt: 't',
      }),
    ]);
    show(await RequestsPage());
    const row = (name: string) => within(screen.getByText(name).closest('article')!);
    expect(
      row('out.example.org').getByRole('button', { name: /Edit the mappings/ }),
    ).toBeInTheDocument();
    expect(
      row('out.example.org').getByRole('button', { name: /Withdraw the request/ }),
    ).toBeInTheDocument();
    expect(row('in.example.org').queryByRole('button', { name: /Withdraw/ })).toBeNull();
    expect(row('gone.example.org').queryByRole('button')).toBeNull();
    expect(row('gone.example.org').getByTestId('exchange-state')).toHaveTextContent('Withdrawn');
  });

  it('shows a request the other exchange withdrew, with no Approve or Reject', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      request({
        requestId: 'r-w',
        peer: 'in.example.org',
        direction: 'incoming',
        state: 'withdrawn',
      }),
    ]);
    show(await RequestsPage());
    expect(screen.getByText('Nothing is waiting for your approval.')).toBeInTheDocument();
    expect(screen.getByText('Withdrawn by in.example.org')).toBeInTheDocument();
    expect(screen.getByTestId('exchange-state')).toHaveTextContent('Withdrawn');
    expect(screen.queryByRole('button')).toBeNull();
  });

  it('shows an undelivered withdrawal with its error collapsed and Resend', async () => {
    vi.mocked(consoleRead).mockResolvedValue([
      request({
        requestId: 'r-w',
        peer: 'out.example.org',
        state: 'withdrawn',
        deliveryError: 'timeout',
      }),
    ]);
    show(await RequestsPage());
    expect(screen.getByText('Could not be delivered')).toBeInTheDocument();
    expect(screen.getByText('timeout').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Withdraw/ })).toBeNull();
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
    const row = (name: string) => within(screen.getByText(name).closest('article')!);
    expect(row('ok.example.org').getByText('Delivered')).toBeInTheDocument();
    expect(row('ok.example.org').queryByRole('button', { name: /Resend/ })).toBeNull();
    expect(row('err.example.org').getByText('Could not be delivered')).toBeInTheDocument();
    expect(row('err.example.org').getByText('connection refused')).toBeInTheDocument();
    expect(row('err.example.org').getByText('Details')).toBeInTheDocument();
    expect(row('err.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('new.example.org').getByText('Not delivered yet')).toBeInTheDocument();
    expect(row('new.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('g.example.org').queryByRole('button')).toBeNull();
    expect(row('g.example.org').getByTitle(PACK_A)).toBeInTheDocument();
    expect(row('g.example.org').queryByTitle(PACK_B)).toBeNull();
    expect(row('g.example.org').getByText('Received')).toBeInTheDocument();
    expect(row('d.example.org').getByRole('button', { name: /Resend/ })).toBeInTheDocument();
    expect(row('old.example.org').queryByRole('button')).toBeNull();
    expect(row('old.example.org').getByText(/Sent/)).toBeInTheDocument();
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

  it('reads the exchange and its events by id, and shows the header, stats and data flow', async () => {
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
    expect(screen.getByText(/Revision 5/)).toBeInTheDocument();
    expect(screen.getByText('b.example.org')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Data flow' })).toBeInTheDocument();
    expect(screen.getByTitle(PACK_A)).toHaveTextContent('Jobs · Job posting 1.0.0');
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

  it('shows the stat tiles from the exchange and its history', async () => {
    load([
      event({ action: 'connect', time: '2026-12-22T09:00:00Z' }),
      event({
        action: 'accepted_received',
        actor: 'peer',
        time: '2026-12-23T09:30:00Z',
        schemaPacks: [
          'https://b.example.org/schemas/blue_dot/provider/job_posting_2.0/attributes.yaml',
        ],
      }),
    ]);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    const tile = (label: string) => screen.getByText(label).closest('div')!;
    expect(tile('We copy')).toHaveTextContent('1 pack');
    expect(tile('They copy')).toHaveTextContent('1 pack');
    expect(tile('Connected since')).toHaveTextContent('Dec 23, 2026');
    expect(tile('Mappings')).toHaveTextContent('1');
  });

  it('shows "None" and a dash when they copy nothing and nothing connected yet', async () => {
    vi.mocked(consoleRead).mockImplementation((async (path: string) =>
      path.includes('/events') ? [] : { ...exchange, requester: [], schemaMappings: [] }) as never);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    expect(screen.getByText('They copy').closest('div')).toHaveTextContent('None');
    expect(screen.getByText('Connected since').closest('div')).toHaveTextContent('—');
    expect(screen.getByText('Mappings').closest('div')).toHaveTextContent('0');
    expect(screen.getByText('Stored as-is')).toBeInTheDocument();
  });

  it('shows the history as a timeline in plain language', async () => {
    load([
      event({
        action: 'request_received',
        actor: 'peer',
        statusBefore: 'absent',
        statusAfter: 'active',
      }),
      event({ time: '2026-12-22T11:00:00Z', action: 'suspend', actor: 'admin@a.org' }),
      event({ time: '2026-12-22T12:00:00Z', action: 'brand_new_thing' }),
    ]);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    expect(screen.queryByRole('table')).toBeNull();
    const received = screen.getByText('Request received').closest('li')!;
    expect(within(received).getByText('b.example.org (message)')).toBeInTheDocument();
    expect(within(received).getByText('absent → active')).toBeInTheDocument();
    expect(within(received).getByTitle(/Dec 22, 2026/)).toBeInTheDocument();
    const suspended = screen.getByText('Suspended', { selector: 'p' }).closest('li')!;
    expect(within(suspended).getByText('by admin@a.org')).toBeInTheDocument();
    expect(screen.getByText('Brand new thing')).toBeInTheDocument();
  });

  it('shows a failed event with a short message and the raw error collapsed', async () => {
    const raw = 'registry PUT Participant/1-5faaf35d returned 500: ' + 'x'.repeat(200);
    load([
      event({
        action: 'accepted_received',
        actor: 'peer',
        statusBefore: 'absent',
        schemaPacks: [
          'https://b.example.org/schemas/blue_dot/provider/job_posting_2.0/attributes.yaml',
        ],
        result: 'failed',
        error: raw,
      }),
    ]);
    show(await DetailPage({ params: Promise.resolve({ id: 'b.example.org' }) }));
    const item = screen.getByText('Approved by Exchange B').closest('li')!;
    expect(within(item).getByText('Could not be saved')).toBeInTheDocument();
    const details = item.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(item).getByText('Details')).toBeInTheDocument();
    expect(details).toHaveTextContent(raw);
    expect(within(item).getByText('Details').closest('summary')).not.toBeNull();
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
