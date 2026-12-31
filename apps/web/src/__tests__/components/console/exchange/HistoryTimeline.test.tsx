import { describe, it, expect } from 'vitest';
import { screen, within } from '@testing-library/react';
import { show } from './helpers';

import { HistoryTimeline } from '@/components/console/exchange/HistoryTimeline';
import type { ExchangeEvent } from '@/lib/exchange-schemas';

const NOW = new Date('2026-12-28T12:00:00Z');
const event = (over: Partial<ExchangeEvent>): ExchangeEvent => ({
  exchangeId: 'b.example.org',
  action: 'suspend',
  actor: 'admin@a.org',
  result: 'ok',
  time: '2026-12-28T11:00:00Z',
  ...over,
});
const timeline = (events: ExchangeEvent[]) =>
  show(<HistoryTimeline events={events} peer="Exchange B" now={NOW} />);

describe('HistoryTimeline', () => {
  it('names what the sync decided as automatic', () => {
    timeline([event({ action: 'sync_paused', actor: 'sync' })]);
    expect(screen.getByText('Automatic')).toBeInTheDocument();
  });

  it.each([
    ['connect', 'Connection requested'],
    ['request_received', 'Request received'],
    ['approve', 'Request approved'],
    ['accepted_received', 'Approved by Exchange B'],
    ['reject', 'Request rejected'],
    ['denied_received', 'Rejected by Exchange B'],
    ['mappings', 'Mappings changed'],
    ['suspend', 'Suspended'],
    ['resume', 'Resumed'],
    ['remove', 'Removed'],
    ['resend', 'Sent again'],
    ['withdraw', 'Request withdrawn'],
    ['withdrawn_received', 'Withdrawn by Exchange B'],
    ['publish', 'Published'],
    ['schema_changed', 'Schema changed'],
    ['sync_paused', 'Sync paused'],
    ['sync_resumed', 'Sync resumed'],
  ])('words %s as "%s"', (action, text) => {
    // An approval carries the packs granted; a refusal grants none.
    timeline([event({ action, schemaPacks: ['https://b.example.org/p.yaml'] })]);
    expect(screen.getByText(text)).toBeInTheDocument();
  });

  it('words the other exchange\'s refusal (accepted_received, no packs) as "Rejected by Exchange B"', () => {
    timeline([event({ action: 'accepted_received' })]);
    expect(screen.getByText('Rejected by Exchange B')).toBeInTheDocument();
  });

  it('humanises an action it does not know', () => {
    timeline([event({ action: 'sync_started' })]);
    expect(screen.getByText('Sync started')).toBeInTheDocument();
  });

  it('shows who did it, relative time with the exact time in the title, and the status change', () => {
    timeline([
      event({
        action: 'request_received',
        actor: 'peer',
        statusBefore: 'absent',
        statusAfter: 'active',
      }),
      event({ time: '2026-12-26T12:00:00Z' }),
    ]);
    const items = screen.getAllByRole('listitem');
    expect(items).toHaveLength(2);
    const first = within(items[0]!);
    expect(first.getByText('b.example.org (message)')).toBeInTheDocument();
    expect(first.getByText('absent → active')).toBeInTheDocument();
    expect(first.getByText('1 hour ago')).toHaveAttribute(
      'title',
      expect.stringMatching(/Dec 28, 2026/),
    );
    expect(within(items[1]!).getByText('by admin@a.org')).toBeInTheDocument();
    expect(within(items[1]!).getByText('2 days ago')).toBeInTheDocument();
    expect(within(items[1]!).queryByText(/→/)).toBeNull();
  });

  it('shows a failed event with a warning, a short message and the raw error collapsed', () => {
    const raw = 'registry PUT Participant/1-5faaf35d returned 500 ' + 'y'.repeat(300);
    timeline([
      event({
        action: 'accepted_received',
        result: 'failed',
        error: raw,
        schemaPacks: [
          'https://b.example.org/schemas/blue_dot/provider/job_posting_2.0/attributes.yaml',
        ],
      }),
    ]);
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Could not be saved')).toBeInTheDocument();
    const details = item.querySelector('details')!;
    expect(details).not.toHaveAttribute('open');
    expect(within(item).getByText('Details')).toBeInTheDocument();
    expect(details).toHaveTextContent(raw);
  });

  it('uses a general message for other failures, and the result when there is no error text', () => {
    timeline([event({ action: 'resume', result: 'peer unreachable' })]);
    const item = screen.getByRole('listitem');
    expect(within(item).getByText('Could not be completed')).toBeInTheDocument();
    expect(item.querySelector('details')).toHaveTextContent('peer unreachable');
  });

  it('shows the raw time when it is not a date', () => {
    timeline([event({ time: 'soon' })]);
    expect(screen.getByText('soon')).toBeInTheDocument();
  });

  it('shows no details for a successful event', () => {
    timeline([event({})]);
    expect(screen.getByRole('listitem').querySelector('details')).toBeNull();
  });
});
