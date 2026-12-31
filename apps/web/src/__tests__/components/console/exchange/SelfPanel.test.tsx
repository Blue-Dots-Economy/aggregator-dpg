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
  unpublished: [],
  changesKnown: false,
  ...over,
});
const current = (over: Partial<ExchangeSelf> = {}) =>
  self({ registered: true, published: true, changesKnown: true, projectionTtl: 7200, ...over });

const ttlInput = () => screen.getByLabelText('Keep copies for') as HTMLInputElement;
const ttlUnit = () => screen.getByLabelText('Unit') as HTMLSelectElement;
const publishButton = () => screen.getByRole('button', { name: 'Publish' });

describe('SelfPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('shows the keep time in its largest whole unit: 2 hours by default, or the current one', () => {
    show(<SelfPanel self={self()} />);
    expect(ttlInput().value).toBe('2');
    expect(ttlUnit().value).toBe('hour');
    show(<SelfPanel self={self({ registered: true, published: true, projectionTtl: 600 })} />);
    expect(screen.getAllByLabelText('Keep copies for')[1]).toHaveValue('10');
    expect(screen.getAllByLabelText('Unit')[1]).toHaveValue('minute');
  });

  it('explains the key fingerprint, the keep time and publishing', () => {
    show(<SelfPanel self={self()} />);
    expect(screen.getByText(/A short code for this exchange's signing key/)).toBeInTheDocument();
    expect(screen.getByText(/How long another exchange may keep its copy/)).toBeInTheDocument();
    expect(
      screen.getByText(/It is done automatically when the exchange is set up/),
    ).toBeInTheDocument();
  });

  it('offers Publish only when something is waiting', () => {
    show(<SelfPanel self={current()} />);
    expect(publishButton()).toBeDisabled();
    expect(screen.getByTestId('publish-status')).toHaveTextContent('Everything is published.');
  });

  it('lists the record types waiting to be published, and offers Publish', () => {
    show(
      <SelfPanel
        self={current({
          unpublished: [
            { itemType: 'job_posting_1.0', pack: 'p1', change: 'changed' },
            { itemType: 'skill_1.0', pack: 'p2', change: 'added' },
            { itemType: 'profile_1.0', pack: 'p3', change: 'removed' },
          ],
        })}
      />,
    );
    const status = screen.getByTestId('publish-status');
    expect(status).toHaveTextContent('job_posting_1.0: its fields changed');
    expect(status).toHaveTextContent('skill_1.0: a new record type');
    expect(status).toHaveTextContent('profile_1.0: no longer offered');
    expect(publishButton()).toBeEnabled();
  });

  it('offers Publish once the keep time is changed, and sends it in seconds', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply(current({ revision: 3 })));
    show(<SelfPanel self={current()} />);
    expect(publishButton()).toBeDisabled();
    fireEvent.change(ttlInput(), { target: { value: '1' } });
    fireEvent.change(ttlUnit(), { target: { value: 'day' } });
    expect(screen.getByTestId('publish-status')).toHaveTextContent('A new keep time');
    fireEvent.click(publishButton());
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Publish' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ projectionTtl: 86400 });
  });

  it('offers Publish when changes could not be checked, and says so', () => {
    show(<SelfPanel self={current({ changesKnown: false })} />);
    expect(screen.getByTestId('publish-status')).toHaveTextContent('Changes could not be checked');
    expect(publishButton()).toBeEnabled();
  });

  it('asks first, then publishes with the TTL, shows the revision and refreshes', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply(self({ registered: true, published: true, revision: 2 })));
    show(<SelfPanel self={self()} />);
    expect(screen.getByTestId('publish-status')).toHaveTextContent('has not been published yet');
    fireEvent.change(ttlInput(), { target: { value: '1' } });
    fireEvent.click(publishButton());
    expect(fetchMock).not.toHaveBeenCalled();
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Other exchanges see the new details');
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
        'Enter a whole number greater than zero.',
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
    expect(screen.getByText('No record types offered.')).toBeInTheDocument();
    expect(screen.queryByText(/Select one to see its fields/)).toBeNull();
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
    expect(within(area).getByLabelText('Keep copies for')).toBeInTheDocument();
    expect(within(area).getByRole('button', { name: 'Publish' })).toBeInTheDocument();
  });
});
