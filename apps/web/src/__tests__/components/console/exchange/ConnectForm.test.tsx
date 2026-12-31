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

  it('sends the ticked packs with their mapping text as content, then opens Requests', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    fireEvent.change(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker'), {
      target: { value: '{"request": "$"}' },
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
      mappings: [{ schemaPack: PACK_B, mapTo: OWN_B, content: '{"request": "$"}' }],
    });
  });

  it('keeps Send disabled after a failed Check until the text is changed and checks clean', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    const text = screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker');
    const send = () => screen.getByRole('button', { name: 'Send request' });
    const runCheck = () =>
      fireEvent.click(
        screen.getByRole('button', { name: 'Check the mapping for blue_dot/jobs/job_seeker' }),
      );
    fireEvent.change(text, { target: { value: 'request: (' } });
    expect(send()).toBeEnabled();
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply({ valid: false, format: 'yaml', errors: [{ message: 'bad', line: 1 }] }),
    );
    runCheck();
    await waitFor(() => expect(send()).toBeDisabled());
    fireEvent.change(text, { target: { value: 'request: ($' } });
    expect(send()).toBeDisabled();
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply({ valid: true, format: 'yaml', errors: [] }),
    );
    runCheck();
    await waitFor(() => expect(send()).toBeEnabled());
  });

  it('sends a pack with an empty editor as its schema only', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(reply({}, 201));
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    await waitFor(() => expect(push).toHaveBeenCalled());
    const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1]![1]?.body));
    expect(body.mappings).toEqual([{ schemaPack: PACK_B, mapTo: OWN_B }]);
  });

  it('no longer offers a mapping file address', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    expect(screen.queryByLabelText(/Mapping file/)).toBeNull();
    expect(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeInTheDocument();
  });

  it('tests the mapping against the exchange being connected to', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    fireEvent.change(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker'), {
      target: { value: 'request: $' },
    });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply({ source: 'live', input: { a: 1 }, output: { b: 1 }, errors: [] }),
    );
    fireEvent.click(
      screen.getByRole('button', {
        name: 'Test the mapping for blue_dot/jobs/job_seeker on a live record of the other exchange',
      }),
    );
    expect(await screen.findByTestId('mapping-test-result')).toBeInTheDocument();
    const [url, init] = vi.mocked(globalThis.fetch).mock.calls[1]!;
    expect(url).toBe('/api/console/exchange/mappings/test');
    expect(JSON.parse(String(init?.body))).toEqual({
      exchangeId: 'b.example.org',
      schemaPack: PACK_B,
      mapTo: OWN_B,
      content: 'request: $',
    });
  });

  it('lists the mapping errors, with lines, when sending is refused', async () => {
    show(<ConnectForm />);
    await check(preview());
    await screen.findByText('AB:CD:EF');
    fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
    fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_seeker'), {
      target: { value: OWN_B },
    });
    fireEvent.change(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker'), {
      target: { value: 'request: (' },
    });
    vi.mocked(globalThis.fetch).mockResolvedValueOnce(
      reply(
        {
          error: {
            code: 'EXCHANGE_MAPPING_INVALID',
            detail: 'the mapping does not check',
            fields: { errors: [{ message: 'unclosed bracket', line: 1 }] },
          },
        },
        400,
      ),
    );
    fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('The mapping has errors:');
    expect(alert).toHaveTextContent('Line 1: unclosed bracket');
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

  describe('same schema here (Q1)', () => {
    const label = 'Our schema for blue_dot/jobs/job_seeker';

    it('pre-selects Not mapped with a note, hides the editor, and sends no mapping', async () => {
      show(<ConnectForm />);
      await check(preview());
      await screen.findByText('AB:CD:EF');
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
      expect(screen.getByLabelText(label)).toHaveValue('');
      expect(screen.getByRole('option', { name: 'Not mapped' })).toBeInTheDocument();
      expect(screen.getByText('Same schema here: no mapping needed')).toBeInTheDocument();
      expect(screen.queryByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeNull();
      expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(reply({}, 201));
      fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
      await waitFor(() => expect(push).toHaveBeenCalled());
      const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1]![1]?.body));
      expect(body).toEqual({ domain: 'b.example.org', schemaPacks: [PACK_B], mappings: [] });
    });

    it('shows the editor again once one of our schemas is chosen', async () => {
      show(<ConnectForm />);
      await check(preview());
      await screen.findByText('AB:CD:EF');
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
      fireEvent.change(screen.getByLabelText(label), { target: { value: OWN_A } });
      expect(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeInTheDocument();
      fireEvent.change(screen.getByLabelText(label), { target: { value: '' } });
      expect(screen.queryByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeNull();
    });
  });

  describe('no matching schema here (Q1)', () => {
    const label = 'Our schema for blue_dot/jobs/job_seeker';

    it('pre-selects nothing, offers no Not mapped, and keeps Send disabled until a target is chosen', async () => {
      show(<ConnectForm />);
      await check(preview({ ownSchemas: [OWN_A] }));
      await screen.findByText('AB:CD:EF');
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
      expect(screen.getByLabelText(label)).toHaveValue('__choose__');
      expect(screen.queryByRole('option', { name: 'Not mapped' })).toBeNull();
      expect(
        screen.getByText('No matching schema here: choose one of ours and add a mapping'),
      ).toBeInTheDocument();
      expect(screen.queryByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeNull();
      expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
      expect(screen.getByText(/Choose one of our schemas for every pack/)).toBeInTheDocument();

      fireEvent.change(screen.getByLabelText(label), { target: { value: OWN_A } });
      expect(screen.getByLabelText('Mapping for blue_dot/jobs/job_seeker')).toBeInTheDocument();
      expect(screen.getByRole('button', { name: 'Send request' })).toBeEnabled();
    });

    it('needs a target for every ticked pack, not for packs left unticked', async () => {
      show(<ConnectForm />);
      await check(preview({ ownSchemas: [] }));
      await screen.findByText('AB:CD:EF');
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
      expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' }));
      expect(screen.queryByText(/Choose one of our schemas for every pack/)).toBeNull();
    });
  });

  describe('current relationship (Q2)', () => {
    const connection = (over: Record<string, unknown>) => ({
      status: 'none',
      grantedPacks: [],
      pendingPacks: [],
      ...over,
    });

    it('shows nothing about a relationship when there is none', async () => {
      show(<ConnectForm />);
      await check(preview({ connection: connection({}) }));
      await screen.findByText('AB:CD:EF');
      expect(screen.queryByText('Current relationship')).toBeNull();
    });

    it('shows an active connection, locks the granted packs, and offers only the new one', async () => {
      show(<ConnectForm />);
      await check(
        preview({ connection: connection({ status: 'active', grantedPacks: [PACK_A] }) }),
      );
      await screen.findByText('AB:CD:EF');
      expect(screen.getByText('Already connected: Active')).toBeInTheDocument();
      const locked = screen.getByRole('checkbox', { name: /blue_dot\/jobs\/job_posting/ });
      expect(locked).toBeChecked();
      expect(locked).toBeDisabled();
      expect(screen.getByText('Already granted')).toBeInTheDocument();
      const fresh = screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_seeker' });
      expect(fresh).toBeEnabled();
      expect(fresh).not.toBeChecked();
      expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();

      fireEvent.click(fresh);
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(reply({}, 201));
      fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
      await waitFor(() => expect(push).toHaveBeenCalled());
      const body = JSON.parse(String(vi.mocked(globalThis.fetch).mock.calls[1]![1]?.body));
      expect(body.schemaPacks).toEqual([PACK_B]);
    });

    it('shows a suspended connection with its status', async () => {
      show(<ConnectForm />);
      await check(
        preview({ connection: connection({ status: 'suspended', grantedPacks: [PACK_A] }) }),
      );
      expect(await screen.findByText('Already connected: Suspended')).toBeInTheDocument();
    });

    it('shows a pending request with its packs and a link to Requests', async () => {
      show(<ConnectForm />);
      await check(
        preview({
          connection: connection({ pendingRequestId: 'r-1', pendingPacks: [PACK_A, PACK_B] }),
        }),
      );
      await screen.findByText('AB:CD:EF');
      expect(screen.getByText(/Request pending\./)).toBeInTheDocument();
      expect(screen.getByRole('link', { name: 'See Requests' })).toHaveAttribute(
        'href',
        '/console/exchange/requests',
      );
      expect(screen.getAllByText('Request pending')).toHaveLength(2);
      expect(screen.getAllByRole('checkbox').every((c) => (c as HTMLInputElement).disabled)).toBe(
        true,
      );
      expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
      expect(screen.getByText(/there is nothing new to ask for/)).toBeInTheDocument();
    });

    it('offers no pack while any request to the exchange is pending, even one it did not ask for', async () => {
      show(<ConnectForm />);
      await check(
        preview({
          connection: connection({
            status: 'active',
            grantedPacks: [],
            pendingRequestId: 'r-1',
            pendingPacks: [PACK_A],
          }),
        }),
      );
      await screen.findByText('AB:CD:EF');
      const other = screen.getByRole('checkbox', { name: /blue_dot\/jobs\/job_seeker/ });
      expect(other).toBeChecked();
      expect(other).toBeDisabled();
      expect(screen.getByRole('button', { name: 'Send request' })).toBeDisabled();
    });

    it.each([
      ['EXCHANGE_PACKS_ALREADY_GRANTED', 'This exchange already grants: Jobs · Job posting 1.0.0.'],
      [
        'EXCHANGE_REQUEST_PENDING',
        'A request for these packs is already pending: Jobs · Job posting 1.0.0.',
      ],
    ])('shows a readable message for a 409 %s', async (code, text) => {
      show(<ConnectForm />);
      await check(preview());
      await screen.findByText('AB:CD:EF');
      fireEvent.click(screen.getByRole('checkbox', { name: 'blue_dot/jobs/job_posting' }));
      fireEvent.change(screen.getByLabelText('Our schema for blue_dot/jobs/job_posting'), {
        target: { value: OWN_A },
      });
      vi.mocked(globalThis.fetch).mockResolvedValueOnce(
        reply({ error: { code, detail: 'raw adapter text', fields: { packs: [PACK_A] } } }, 409),
      );
      fireEvent.click(screen.getByRole('button', { name: 'Send request' }));
      expect(await screen.findByRole('alert')).toHaveTextContent(text);
      expect(push).not.toHaveBeenCalled();
    });
  });
});
