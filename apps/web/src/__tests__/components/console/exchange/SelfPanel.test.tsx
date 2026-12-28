import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { reply, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push: vi.fn() }) }));

import { SelfPanel } from '@/components/console/exchange/SelfPanel';
import type { ExchangeSelf } from '@/lib/exchange-schemas';

const self = (over: Partial<ExchangeSelf> = {}): ExchangeSelf => ({
  id: 'a.example.org',
  name: 'Exchange A',
  registered: false,
  published: false,
  schemaPacks: [],
  ...over,
});

const ttlInput = () => screen.getByLabelText('Projection TTL (seconds)') as HTMLInputElement;
const publishButton = () => screen.getByRole('button', { name: 'Publish' });

describe('SelfPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('defaults the TTL to 7200, or to the current one', () => {
    show(<SelfPanel self={self()} />);
    expect(ttlInput().value).toBe('7200');
    show(<SelfPanel self={self({ registered: true, published: true, projectionTtl: 600 })} />);
    expect(screen.getAllByLabelText('Projection TTL (seconds)')[1]).toHaveValue('600');
  });

  it('asks first, then publishes with the TTL, shows the revision and refreshes', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply(self({ registered: true, published: true, revision: 2 })));
    show(<SelfPanel self={self()} />);
    fireEvent.change(ttlInput(), { target: { value: '3600' } });
    fireEvent.click(publishButton());
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('signs this exchange');
    expect(dialog).toHaveTextContent('registers this exchange');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Publish' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('Published, revision 2.'),
    );
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/console/exchange/self/publish');
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      projectionTtl: 3600,
    });
    expect(refresh).toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('does nothing when the confirmation is cancelled', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    show(<SelfPanel self={self()} />);
    fireEvent.click(publishButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each(['', '0', '-5', '1.5', 'abc', '12s', '99999999999999999999'])(
    'refuses the TTL "%s" without opening the dialog or calling the API',
    (value) => {
      const fetchMock = vi.spyOn(globalThis, 'fetch');
      show(<SelfPanel self={self()} />);
      fireEvent.change(ttlInput(), { target: { value } });
      fireEvent.click(publishButton());
      expect(screen.getByRole('alert')).toHaveTextContent(
        'Enter a whole number of seconds greater than zero.',
      );
      expect(screen.queryByRole('dialog')).toBeNull();
      expect(fetchMock).not.toHaveBeenCalled();
    },
  );

  it("shows the API's message when publishing fails, and does not refresh", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({ error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', message: 'adapter down' } }, 502),
    );
    show(<SelfPanel self={self()} />);
    fireEvent.click(publishButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('adapter down'));
    expect(refresh).not.toHaveBeenCalled();
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('shows a translated message when the API gives none', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    show(<SelfPanel self={self()} />);
    fireEvent.click(publishButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("We couldn't reach the server."),
    );
  });

  it('offers the schemas of the packs, each opening into its fields', async () => {
    const pack = 'https://a.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/';
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({
        pack,
        title: 'Job posting',
        sections: [],
        fields: [{ name: 'title', title: 'Job title', required: true, private: false }],
      }),
    );
    show(<SelfPanel self={self({ registered: true, published: true, schemaPacks: [pack] })} />);
    fireEvent.click(screen.getByRole('button', { name: /Job posting/ }));
    expect(await screen.findByText('Job title')).toBeInTheDocument();
    expect(fetchMock.mock.calls[0]![0]).toBe(
      `/api/console/exchange/schemas?pack=${encodeURIComponent(pack)}`,
    );
  });

  it('says so when no pack is offered, and shows no pills', () => {
    show(<SelfPanel self={self()} />);
    expect(screen.getByText('No packs offered.')).toBeInTheDocument();
    expect(screen.queryByText('Select a pack to see its fields.')).toBeNull();
  });

  it('shows the name, id and a published pill with the revision', () => {
    show(
      <SelfPanel
        self={self({
          registered: true,
          published: true,
          revision: 1,
          issuedAt: '2026-12-22T10:00:00Z',
        })}
      />,
    );
    expect(screen.getByText('Exchange A')).toBeInTheDocument();
    expect(screen.getByText('a.example.org')).toBeInTheDocument();
    expect(screen.getByTestId('self-state')).toHaveTextContent('Published · revision 1');
    expect(screen.getByText(/Issued .*Dec 22, 2026/)).toBeInTheDocument();
  });

  it.each([
    [7200, '2 hours (7,200 s)'],
    [86400, '1 day (86,400 s)'],
    [90, '90 seconds'],
    [120, '2 minutes (120 s)'],
    [7261, '7,261 seconds'],
  ])('shows a TTL of %i seconds as "%s"', (projectionTtl, text) => {
    show(<SelfPanel self={self({ registered: true, published: true, projectionTtl })} />);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('shortens the fingerprint, keeps the full value in its title and copies it', async () => {
    const full = 'dde0c5178eab871009f624e12ff49ab3969211fbf9642fe77e4d524a62994a0a';
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(<SelfPanel self={self({ registered: true, published: true, keyFingerprint: full })} />);
    const short = screen.getByText('dde0c5…4a0a');
    expect(short).toHaveAttribute('title', full);
    expect(screen.queryByText(full)).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Copy key fingerprint' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith(full));
    expect(await screen.findByText('Copied')).toBeInTheDocument();
  });

  it('keeps Publish in its own area, apart from the facts', () => {
    show(<SelfPanel self={self()} />);
    const area = screen.getByRole('heading', { name: 'Publish' }).parentElement!;
    expect(within(area).getByLabelText('Projection TTL (seconds)')).toBeInTheDocument();
    expect(within(area).getByRole('button', { name: 'Publish' })).toBeInTheDocument();
  });
});
