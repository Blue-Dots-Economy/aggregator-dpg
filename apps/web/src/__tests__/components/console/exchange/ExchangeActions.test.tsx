import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { reply, show } from './helpers';

const refresh = vi.fn();
const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh, push }) }));

import { ExchangeActions } from '@/components/console/exchange/ExchangeActions';

describe('ExchangeActions', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('asks first, suspends, then says how many copied records were deleted', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply({ status: 'suspended', deleted: 4 }));
    show(<ExchangeActions id="b.example.org" status="active" />);
    expect(screen.queryByRole('button', { name: 'Resume' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('4 copied records deleted.'),
    );
    expect(fetchMock.mock.calls[0]![0]).toBe(
      '/api/console/exchange/exchanges/b.example.org/suspend',
    );
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
    expect(refresh).toHaveBeenCalled();
  });

  it('says one record in the singular', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply({ status: 'suspended', deleted: 1 }));
    show(<ExchangeActions id="b.example.org" status="active" />);
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Suspend' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent('1 copied record deleted.'),
    );
  });

  it('does nothing when the confirmation is cancelled', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    show(<ExchangeActions id="b.example.org" status="active" />);
    fireEvent.click(screen.getByRole('button', { name: 'Suspend' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('offers Resume only when suspended, and resumes without asking', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply({ status: 'active' }));
    show(<ExchangeActions id="b.example.org" status="suspended" />);
    expect(screen.queryByRole('button', { name: 'Suspend' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Exchange resumed.'));
    expect(fetchMock.mock.calls[0]![0]).toBe(
      '/api/console/exchange/exchanges/b.example.org/resume',
    );
    expect(refresh).toHaveBeenCalled();
  });

  it('removes after confirmation and goes back to the list', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply({ status: 'absent', deleted: 2 }));
    show(<ExchangeActions id="b.example.org" status="active" />);
    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Remove' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/console/exchange'));
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/console/exchange/exchanges/b.example.org');
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('DELETE');
  });

  it('starts a sync of an exchange we copy from, without asking', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply({ status: 'started' }, 202));
    show(<ExchangeActions id="b.example.org" status="active" canSync />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() =>
      expect(screen.getByRole('status')).toHaveTextContent(
        'Sync started. New and changed records are copied within a few minutes.',
      ),
    );
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/console/exchange/exchanges/b.example.org/sync');
    expect(fetchMock.mock.calls[0]![1]?.method).toBe('POST');
    expect(refresh).toHaveBeenCalled();
  });

  it('offers Sync now only for an active exchange we copy from', () => {
    const { unmount } = show(<ExchangeActions id="b.example.org" status="active" />);
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
    unmount();
    show(<ExchangeActions id="b.example.org" status="suspended" canSync />);
    expect(screen.queryByRole('button', { name: 'Sync now' })).toBeNull();
  });

  it('says so when a sync is already running', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply(
        {
          error: {
            code: 'EXCHANGE_SYNC_RUNNING',
            message: 'A sync is already running. Try again when it ends.',
          },
        },
        409,
      ),
    );
    show(<ExchangeActions id="b.example.org" status="active" canSync />);
    fireEvent.click(screen.getByRole('button', { name: 'Sync now' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent('A sync is already running.'),
    );
  });

  it("shows the API's message when it fails, and stays", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({ error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', message: 'adapter down' } }, 502),
    );
    show(<ExchangeActions id="b.example.org" status="suspended" />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('adapter down'));
    expect(refresh).not.toHaveBeenCalled();
  });

  it('falls back to a translated message when the API gives none', async () => {
    vi.spyOn(globalThis, 'fetch').mockRejectedValue(new TypeError('offline'));
    show(<ExchangeActions id="b.example.org" status="suspended" />);
    fireEvent.click(screen.getByRole('button', { name: 'Resume' }));
    await waitFor(() =>
      expect(screen.getByRole('alert')).toHaveTextContent("We couldn't reach the server"),
    );
  });
});
