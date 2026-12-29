import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor, within } from '@testing-library/react';
import { OWN_A, OWN_B, PACK_A, PACK_B, reply, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { OutgoingRequestActions } from '@/components/console/exchange/OutgoingRequestActions';
import type { ExchangeRequest } from '@/lib/exchange-schemas';

const RID = '0f8fad5b-d9cb-469f-a165-70867728950e';
const URL_A = 'https://a.example.org/mappings/c/p-1.json';
const request: ExchangeRequest = {
  requestId: RID,
  peer: 'c.example.org',
  direction: 'outgoing',
  state: 'pending',
  schemaPacks: [PACK_A, PACK_B],
  grantedPacks: [],
  mappings: [{ schemaPack: PACK_A, mapTo: OWN_B, mapping: URL_A }],
  issuedAt: '2026-12-22T10:00:00Z',
  expiresAt: '2026-12-29T10:00:00Z',
};
const preview = (ownSchemas: string[]) => ({
  id: 'c.example.org',
  name: 'Exchange C',
  operator: 'Org C',
  status: 'Active',
  revision: 1,
  keyFingerprint: 'f',
  schemaPacks: [PACK_A, PACK_B],
  ageGatedDomains: [],
  operatingProfile: [],
  ownSchemas,
});

const SAVED = '{"request":"$"}';
const saved = () =>
  reply({ schemaPack: PACK_A, mapTo: OWN_B, url: URL_A, format: 'json', content: SAVED });

const edit = () => screen.getByRole('button', { name: /Edit the mappings/ });

describe('OutgoingRequestActions: Edit mappings', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('opens the editor pre-filled from the request, and saves with a PUT', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());

    const first = await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    expect(first).toHaveValue(OWN_B);
    expect(screen.getByLabelText('Mapping for blue_dot/jobs/job_posting')).toHaveValue(SAVED);
    expect(fetchMock.mock.calls[1]![0]).toBe(
      `/api/console/exchange/requests/${RID}/mapping?schemaPack=${encodeURIComponent(PACK_A)}`,
    );
    // The other pack has no stored mapping and the same schema here.
    expect(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker')).toHaveValue('');
    expect(screen.getByText('Same schema here: no mapping needed')).toBeInTheDocument();
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/console/exchange/preview');
    expect(JSON.parse(String(init?.body))).toEqual({ domain: 'c.example.org' });

    // Unchanged text keeps the stored mapping by its address.
    fetchMock.mockResolvedValueOnce(reply({ ...request }));
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [putUrl, putInit] = fetchMock.mock.calls[2]!;
    expect(putUrl).toBe(`/api/console/exchange/requests/${RID}/mappings`);
    expect(putInit?.method).toBe('PUT');
    expect(JSON.parse(String(putInit?.body))).toEqual({
      mappings: [{ schemaPack: PACK_A, mapTo: OWN_B, mapping: URL_A }],
    });
  });

  it('sends new text as content', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    fireEvent.change(await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting'), {
      target: { value: 'request: $' },
    });
    fetchMock.mockResolvedValueOnce(reply(request));
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body)).mappings).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_B, content: 'request: $' },
    ]);
  });

  it('starts empty and keeps the stored mapping when its text cannot be read', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(
        reply({ error: { code: 'EXCHANGE_PEER_FAILED', detail: 'down' } }, 502),
      );
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    expect(await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting')).toHaveValue('');
    expect(screen.getByText(/could not be read/i)).toBeInTheDocument();
    fetchMock.mockResolvedValueOnce(reply(request));
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    expect(JSON.parse(String(fetchMock.mock.calls[2]![1]?.body)).mappings).toEqual([
      { schemaPack: PACK_A, mapTo: OWN_B, mapping: URL_A },
    ]);
  });

  it('keeps Save disabled after a failed Check until the text checks clean or is emptied', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    const text = await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting');
    const save = () => screen.getByRole('button', { name: 'Save mappings' });
    const check = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Check the mapping for blue_dot/jobs/job_posting' }),
      );
    expect(save()).toBeEnabled();

    fireEvent.change(text, { target: { value: 'request: (' } });
    fetchMock.mockResolvedValueOnce(
      reply({ valid: false, format: 'yaml', errors: [{ message: 'bad', line: 1 }] }),
    );
    check();
    await screen.findByText(/Line 1: bad/);
    expect(save()).toBeDisabled();

    // Editing alone does not release it.
    fireEvent.change(text, { target: { value: 'request: ($' } });
    expect(save()).toBeDisabled();
    expect(screen.getByText(/Check again/)).toBeInTheDocument();

    fetchMock.mockResolvedValueOnce(reply({ valid: true, format: 'yaml', errors: [] }));
    check();
    await waitFor(() => expect(save()).toBeEnabled());

    // A new failure, then emptying the text releases it.
    fetchMock.mockResolvedValueOnce(
      reply({ valid: false, format: 'yaml', errors: [{ message: 'bad' }] }),
    );
    check();
    await waitFor(() => expect(save()).toBeDisabled());
    fireEvent.change(text, { target: { value: '' } });
    expect(save()).toBeEnabled();
  });

  it('keeps Save disabled while a pack with no matching schema here has no target', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(preview([OWN_B])));
    show(<OutgoingRequestActions request={{ ...request, mappings: [] }} />);
    fireEvent.click(edit());
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeDisabled();
    expect(screen.getByText(/Choose one of our schemas for every pack/)).toBeInTheDocument();
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_posting'), {
      target: { value: OWN_B },
    });
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeEnabled();
  });

  it('lists the mapping errors when the save is refused', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting');
    fetchMock.mockResolvedValueOnce(
      reply(
        {
          error: {
            code: 'EXCHANGE_MAPPING_INVALID',
            fields: { errors: [{ message: 'unclosed bracket', line: 3 }] },
          },
        },
        400,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('Line 3: unclosed bracket');
    expect(refresh).not.toHaveBeenCalled();
  });

  it('says the request is no longer pending on a 409 EXCHANGE_NOT_PENDING', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview([OWN_A, OWN_B])))
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    await screen.findByLabelText('Mapping for blue_dot/jobs/job_posting');
    fetchMock.mockResolvedValueOnce(
      reply({ error: { code: 'EXCHANGE_NOT_PENDING', detail: 'raw' } }, 409),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('no longer pending');
  });

  it('shows the error when the schemas cannot be read, and Cancel closes the editor', async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        reply({ error: { code: 'EXCHANGE_PEER_FAILED', detail: 'peer down' } }, 502),
      )
      .mockResolvedValueOnce(saved());
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(edit());
    expect(await screen.findByRole('alert')).toHaveTextContent('peer down');
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(edit()).toBeInTheDocument();
  });
});

describe('OutgoingRequestActions: Withdraw', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('asks first, explaining what happens, and does nothing on Cancel', () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch');
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(screen.getByRole('button', { name: /Withdraw the request/ }));
    const dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Withdraw this request?');
    expect(dialog).toHaveTextContent('c.example.org is told you withdrew it');
    expect(dialog).toHaveTextContent('can no longer be approved');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Cancel' }));
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('posts the withdrawal after confirming, then refreshes', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply({ ...request, state: 'withdrawn' }));
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(screen.getByRole('button', { name: /Withdraw the request/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(refresh).toHaveBeenCalled());
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/console/exchange/requests/${RID}/withdraw`);
    expect(init?.method).toBe('POST');
  });

  it("shows the API's message when the withdrawal fails, and the pending message on 409", async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(
        reply({ error: { code: 'EXCHANGE_ADAPTER_UNAVAILABLE', detail: 'down' } }, 502),
      );
    show(<OutgoingRequestActions request={request} />);
    fireEvent.click(screen.getByRole('button', { name: /Withdraw the request/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Withdraw' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('down');
    expect(refresh).not.toHaveBeenCalled();

    fetchMock.mockResolvedValueOnce(reply({ error: { code: 'EXCHANGE_NOT_PENDING' } }, 409));
    fireEvent.click(screen.getByRole('button', { name: /Withdraw the request/ }));
    fireEvent.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Withdraw' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('no longer pending'));
  });
});
