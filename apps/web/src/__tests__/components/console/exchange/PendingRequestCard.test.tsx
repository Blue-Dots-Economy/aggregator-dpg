import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { PACK_A, PACK_B, reply, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { PendingRequestCard } from '@/components/console/exchange/PendingRequestCard';
import { ResendRequestButton } from '@/components/console/exchange/ResendRequestButton';

const RID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const request = {
  requestId: RID,
  peer: 'c.example.org',
  direction: 'incoming',
  state: 'pending',
  schemaPacks: [PACK_A, PACK_B],
  grantedPacks: [],
  mappings: [],
  issuedAt: '2026-12-22T10:00:00Z',
  expiresAt: '2026-12-29T10:00:00Z',
};

describe('PendingRequestCard', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('says the request is no longer pending when approving gets 409 EXCHANGE_NOT_PENDING', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      reply({ error: { code: 'EXCHANGE_NOT_PENDING', detail: 'raw' } }, 409),
    );
    show(<PendingRequestCard request={request} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer pending');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('shows the sender and every pack ticked, with a plain Approve', () => {
    show(<PendingRequestCard request={request} />);
    expect(screen.getByText('From c.example.org')).toBeInTheDocument();
    expect(screen.getAllByRole('checkbox')).toHaveLength(2);
    screen.getAllByRole('checkbox').forEach((c) => expect(c).toBeChecked());
    expect(screen.getByRole('button', { name: 'Approve' })).toBeInTheDocument();
    expect(screen.getByTitle(PACK_A)).toHaveTextContent('Jobs · Job posting 1.0.0');
    expect(screen.getByTestId('exchange-state')).toHaveTextContent('Pending');
  });

  it('approves the ticked packs only, labelled n of m', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply({ ...request, state: 'granted' }));
    show(<PendingRequestCard request={request} />);
    fireEvent.click(screen.getByRole('checkbox', { name: 'Jobs · Job seeker 1.0.0' }));
    fireEvent.click(screen.getByRole('button', { name: 'Approve 1 of 2' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/console/exchange/requests/${RID}/approve`);
    expect(JSON.parse(String(init?.body))).toEqual({ schemaPacks: [PACK_A] });
  });

  it('cannot approve with no pack ticked', () => {
    show(<PendingRequestCard request={request} />);
    screen.getAllByRole('checkbox').forEach((c) => fireEvent.click(c));
    expect(screen.getByRole('button', { name: 'Approve 0 of 2' })).toBeDisabled();
  });

  it('rejects only after confirmation', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValue(reply({ ...request, state: 'denied' }));
    show(<PendingRequestCard request={request} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Reject' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/console/exchange/requests/${RID}/reject`);
  });

  it('closes the confirmation on Cancel', () => {
    show(<PendingRequestCard request={request} />);
    fireEvent.click(screen.getByRole('button', { name: 'Reject' }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Cancel' }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it("shows the API's message when approving fails", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({ error: { code: 'CONFLICT', message: 'c.example.org is suspended' } }, 409),
    );
    show(<PendingRequestCard request={request} />);
    fireEvent.click(screen.getByRole('button', { name: 'Approve' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('c.example.org is suspended');
    expect(refresh).not.toHaveBeenCalled();
  });
});

describe('ResendRequestButton', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('sends again and refreshes', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(reply(request));
    show(<ResendRequestButton requestId={RID} peer="c.example.org" />);
    fireEvent.click(screen.getByRole('button', { name: 'Resend the request with c.example.org' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(fetchMock.mock.calls[0]![0]).toBe(`/api/console/exchange/requests/${RID}/resend`);
  });

  it("shows the API's message when it fails", async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({ error: { code: 'BAD_GATEWAY', message: 'c.example.org refused: 500' } }, 502),
    );
    show(<ResendRequestButton requestId={RID} peer="c.example.org" />);
    fireEvent.click(screen.getByRole('button', { name: /Resend/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('c.example.org refused: 500');
    expect(refresh).not.toHaveBeenCalled();
  });
});
