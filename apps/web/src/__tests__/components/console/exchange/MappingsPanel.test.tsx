import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { OWN_A, OWN_B, PACK_A, PACK_B, reply, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { MappingsPanel } from '@/components/console/exchange/MappingsPanel';

const preview = {
  id: 'b.example.org',
  name: 'B',
  operator: 'Op',
  status: 'Active',
  revision: 2,
  keyFingerprint: 'ab',
  schemaPacks: [PACK_A, PACK_B],
  ageGatedDomains: [],
  operatingProfile: [],
  ownSchemas: [OWN_A, OWN_B],
};

describe('MappingsPanel', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('lists the saved mappings with short names and the file', () => {
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A, mapping: 'https://m.example.org/a.json' }]}
      />,
    );
    expect(screen.getAllByText('blue_dot/jobs/job_posting')).toHaveLength(2);
    expect(screen.getByText('https://m.example.org/a.json')).toBeInTheDocument();
  });

  it('shows an empty state and no editor when there are no packs', () => {
    show(<MappingsPanel id="b.example.org" packs={[]} mappings={[]} />);
    expect(screen.getByText('No mappings.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Change mappings' })).toBeNull();
  });

  it('edits and saves with a PUT', async () => {
    const fetchMock = vi
      .spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview))
      .mockResolvedValueOnce(reply({ schemaMappings: [] }));
    show(
      <MappingsPanel
        id="b.example.org"
        packs={[PACK_A, PACK_B]}
        mappings={[{ schemaPack: PACK_A, mapTo: OWN_A }]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    const select = await screen.findByLabelText('Our schema for blue_dot/jobs/job_seeker');
    expect(fetchMock.mock.calls[0]![0]).toBe('/api/console/exchange/preview');
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({
      domain: 'b.example.org',
    });
    fireEvent.change(select, { target: { value: OWN_B } });
    fireEvent.change(screen.getByLabelText('Mapping file for blue_dot/jobs/job_seeker'), {
      target: { value: 'https://m.example.org/b.json' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    await waitFor(() => expect(screen.getByText('Mappings saved.')).toBeInTheDocument());
    const [url, init] = fetchMock.mock.calls[1]!;
    expect(url).toBe('/api/console/exchange/exchanges/b.example.org/mappings');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({
      mappings: [
        { schemaPack: PACK_A, mapTo: OWN_A },
        { schemaPack: PACK_B, mapTo: OWN_B, mapping: 'https://m.example.org/b.json' },
      ],
    });
    expect(refresh).toHaveBeenCalled();
  });

  it('refuses a mapping file that is not https, without saving', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(preview));
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.change(screen.getByLabelText('Mapping file for blue_dot/jobs/job_posting'), {
      target: { value: 'http://m.example.org/a.json' },
    });
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    expect(
      await screen.findByText('The mapping file must be an https address.'),
    ).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('cancels back to the list', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(reply(preview));
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(screen.getByRole('button', { name: 'Change mappings' })).toBeInTheDocument();
  });

  it('shows the message when the schemas cannot be read, and cannot save', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      reply({ error: { code: 'BAD_GATEWAY', message: 'could not verify b.example.org' } }, 502),
    );
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('could not verify b.example.org');
    expect(screen.getByRole('button', { name: 'Save mappings' })).toBeDisabled();
  });

  it("shows the API's message when the save fails, and stays in the editor", async () => {
    vi.spyOn(globalThis, 'fetch')
      .mockResolvedValueOnce(reply(preview))
      .mockResolvedValueOnce(
        reply({ error: { code: 'BAD_REQUEST', message: 'two mappings name x' } }, 400),
      );
    show(<MappingsPanel id="b.example.org" packs={[PACK_A]} mappings={[]} />);
    fireEvent.click(screen.getByRole('button', { name: 'Change mappings' }));
    await screen.findByLabelText('Our schema for blue_dot/jobs/job_posting');
    fireEvent.click(screen.getByRole('button', { name: 'Save mappings' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('two mappings name x');
    expect(refresh).not.toHaveBeenCalled();
  });
});
