import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { OWN_A, OWN_B, PACK_A, PACK_B, reply, show } from './helpers';

const push = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push }) }));

import { ConnectForm } from '@/components/console/exchange/ConnectForm';

const preview = (over: Record<string, unknown> = {}) => ({
  id: 'b.example.org',
  name: 'Exchange B',
  operator: 'Org B',
  status: 'Active',
  revision: 7,
  keyFingerprint: 'AB:CD:EF',
  schemaPacks: [PACK_A, PACK_B],
  ageGatedDomains: ['jobs'],
  operatingProfile: [],
  ownSchemas: [OWN_A, OWN_B],
  ...over,
});

async function check(body: unknown, status = 200) {
  vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(body, status));
  fireEvent.change(screen.getByLabelText('Exchange id'), { target: { value: ' b.example.org ' } });
  fireEvent.click(screen.getByRole('button', { name: 'Check' }));
}

describe('ConnectForm', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('keeps Check disabled until an id is typed', () => {
    show(<ConnectForm />);
    expect(screen.getByRole('button', { name: 'Check' })).toBeDisabled();
  });

  it('checks the exchange and shows what it declares', async () => {
    show(<ConnectForm />);
    await check(preview());
    expect(await screen.findByText('AB:CD:EF')).toBeInTheDocument();
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[0]!;
    expect(url).toBe('/api/console/exchange/preview');
    expect(JSON.parse(String(init?.body))).toEqual({ domain: 'b.example.org' });
    expect(screen.getAllByText('Exchange B').length).toBeGreaterThan(0);
    expect(screen.getByText('Org B')).toBeInTheDocument();
    expect(screen.getByText('jobs')).toBeInTheDocument();
    expect(screen.getByText(/Compare this fingerprint/)).toBeInTheDocument();
    expect(screen.getByTestId('exchange-state')).toHaveTextContent('Active');
  });

  it('keeps Send disabled until a pack is ticked', async () => {
    show(<ConnectForm />);
    await check(preview());
    const send = await screen.findByRole('button', { name: 'Send request' });
    expect(send).toBeDisabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_posting' }));
    expect(send).toBeEnabled();
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_posting' }));
    expect(send).toBeDisabled();
  });

  it('disables Send, with a reason, when the exchange is not active', async () => {
    show(<ConnectForm />);
    await check(preview({ status: 'Suspended' }));
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_posting' }));
    expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
    expect(screen.getByRole('alert')).toHaveTextContent('This exchange is Suspended.');
  });

  it('says so when the exchange publishes no packs', async () => {
    show(<ConnectForm />);
    await check(preview({ schemaPacks: [] }));
    expect(await screen.findByText('This exchange publishes no packs.')).toBeInTheDocument();
  });

  it('sends the ticked packs with their mappings, then opens Requests', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    fireEvent.change(screen.getByLabelText('Mapping file for blue_dot/jobs/job_seeker'), {
      target: { value: 'https://m.example.org/s.json' },
    });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply({ requestId: 'r', state: 'pending' }, 201),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(push).toHaveBeenCalledWith('/console/exchange/requests'));
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[1]!;
    expect(url).toBe('/api/console/exchange/exchanges');
    expect(JSON.parse(String(init?.body))).toEqual({
      domain: 'b.example.org',
      schemaPacks: [PACK_B],
      mappings: [{ schemaPack: PACK_B, mapTo: OWN_B, mapping: 'https://m.example.org/s.json' }],
    });
  });

  it('refuses a mapping file that is not https', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Mapping file for blue_dot/jobs/job_seeker'), {
      target: { value: 'ftp://x' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(
      await screen.findByText('The mapping file must be an https address.'),
    ).toBeInTheDocument();
    expect(globalThis.fetch).toHaveBeenCalledTimes(1);
    expect(push).not.toHaveBeenCalled();
  });

  it("shows the API's message when the check fails", async () => {
    show(<ConnectForm />);
    await check({ error: { code: 'BAD_GATEWAY', message: 'could not verify b.example.org' } }, 502);
    expect(await screen.findByRole('alert')).toHaveTextContent('could not verify b.example.org');
    expect(screen.queryByRole('button', { name: 'Send request' })).toBeNull();
  });

  it("shows the API's message when sending fails, and stays", async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_posting' }));
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply({ error: { code: 'CONFLICT', message: 'a request to b.example.org is pending' } }, 409),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'a request to b.example.org is pending',
    );
    expect(push).not.toHaveBeenCalled();
  });

  it('submits the check with Enter', async () => {
    show(<ConnectForm />);
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(preview()));
    fireEvent.change(screen.getByLabelText('Exchange id'), { target: { value: 'b.example.org' } });
    fireEvent.submit(screen.getByLabelText('Exchange id').closest('form')!);
    expect(await screen.findByText('AB:CD:EF')).toBeInTheDocument();
  });
});
