import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { fireEvent, screen, waitFor } from '@testing-library/react';
import { reply, show } from './helpers';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { SchemaChecksBanner } from '@/components/console/exchange/SchemaChecksBanner';
import type { SchemaCheck } from '@/lib/exchange-schemas';

const PACK = 'https://b.example.org/schemas/blue_dot/provider/job_posting_2.0/attributes.yaml';
const empty = { added: [], removed: [], retyped: [], requiredAdded: [] };

function check(over: Partial<SchemaCheck>): SchemaCheck {
  return { schemaPack: PACK, state: 'ok', checkedAt: 't', breaking: [], newerPacks: [], ...over };
}

describe('SchemaChecksBanner', () => {
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => vi.restoreAllMocks());

  it('shows nothing when every pack syncs', () => {
    const { container } = show(
      <SchemaChecksBanner id="b.example.org" peer="B" checks={[check({})]} />,
    );
    expect(container).toBeEmptyDOMElement();
  });

  it('shows a breaking change with what changed, and a link to the mappings', () => {
    show(
      <SchemaChecksBanner
        id="b.example.org"
        peer="Exchange B"
        checks={[
          check({
            state: 'paused',
            reason: 'schema_changed',
            breaking: ['removed title'],
            diff: {
              theirs: {
                ...empty,
                removed: ['title'],
                retyped: [{ field: 'pay', from: 'number', to: 'string' }],
              },
              ours: { ...empty, requiredAdded: ['grade'] },
            },
          }),
        ]}
      />,
    );
    expect(
      screen.getByText('Sync of blue_dot/provider/job_posting_2.0 is paused'),
    ).toBeInTheDocument();
    expect(screen.getByText(/Exchange B changed a schema we copy/)).toBeInTheDocument();
    expect(screen.getByText('Breaks the mapping: removed title')).toBeInTheDocument();
    expect(screen.getByText('Removed: title')).toBeInTheDocument();
    expect(screen.getByText('Type changed: pay (number → string)')).toBeInTheDocument();
    expect(screen.getByText('Now required: grade')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Fix mapping' })).toHaveAttribute('href', '#data-flow');
  });

  it('shows a pause on failures and resumes it', async () => {
    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply({
        id: 'b.example.org',
        name: 'B',
        status: 'active',
        source: [PACK],
        requester: [],
        schemaMappings: [],
      }),
    );
    show(
      <SchemaChecksBanner
        id="b.example.org"
        peer="B"
        checks={[check({ state: 'paused', reason: 'failures', seen: 40, failed: 3 })]}
      />,
    );
    expect(screen.getByText(/3 of 40 records failed in the last sync/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Resume sync' }));
    await waitFor(() => expect(screen.getByRole('status')).toHaveTextContent('Sync resumed.'));
    expect(fetchMock.mock.calls[0]![0]).toBe(
      '/api/console/exchange/exchanges/b.example.org/packs/resume',
    );
    expect(JSON.parse(String(fetchMock.mock.calls[0]![1]?.body))).toEqual({ schemaPack: PACK });
    expect(refresh).toHaveBeenCalled();
  });

  it('says why a resume failed', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue(
      reply(
        { error: { code: 'EXCHANGE_CONFLICT', message: 'sync of the pack is not paused' } },
        409,
      ),
    );
    show(
      <SchemaChecksBanner
        id="b.example.org"
        peer="B"
        checks={[check({ state: 'paused', reason: 'failures' })]}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'Resume sync' }));
    await waitFor(() => expect(screen.getByRole('alert')).toBeInTheDocument());
    expect(refresh).not.toHaveBeenCalled();
  });

  it('notes a newer version the other exchange publishes', () => {
    show(
      <SchemaChecksBanner
        id="b.example.org"
        peer="B"
        checks={[check({ newerPacks: [PACK.replace('job_posting_2.0', 'job_posting_3.0')] })]}
      />,
    );
    expect(screen.getByRole('note')).toHaveTextContent(
      'B now publishes blue_dot/provider/job_posting_3.0. Moving to it needs a new connection request.',
    );
  });
});
