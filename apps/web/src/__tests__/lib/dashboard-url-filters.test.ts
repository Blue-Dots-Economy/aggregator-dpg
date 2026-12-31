import { describe, it, expect } from 'vitest';
import {
  NO_FILTERS,
  isJoinDay,
  parseUrlFilters,
  writeUrlFilters,
} from '@/lib/dashboard-url-filters';

const KNOWN = ['new', 'active', 'at_risk', 'inactive'];
const read = (qs: string) => parseUrlFilters(new URLSearchParams(qs), KNOWN);

describe('parseUrlFilters', () => {
  it('reads every filter from the URL, in display order', () => {
    expect(
      read('status=active,new&lifecycle=draft,live&joined_from=2026-11-01&joined_to=2026-11-30'),
    ).toEqual({
      filters: {
        statuses: ['new', 'active'],
        profileStatuses: ['live', 'draft'],
        from: '2026-11-01',
        to: '2026-11-30',
      },
      statusPending: false,
    });
  });

  it('is no filter for an empty URL', () => {
    expect(read('')).toEqual({ filters: NO_FILTERS, statusPending: false });
  });

  it('drops unknown, repeated, empty and malformed statuses', () => {
    expect(read('status=bogus,new,new,,AT-RISK!,inactive').filters.statuses).toEqual([
      'new',
      'inactive',
    ]);
    expect(read('status=bogus').filters.statuses).toEqual([]);
  });

  it('waits for the known statuses before using a status list', () => {
    expect(parseUrlFilters(new URLSearchParams('status=new'), undefined)).toEqual({
      filters: NO_FILTERS,
      statusPending: true,
    });
    expect(parseUrlFilters(new URLSearchParams('lifecycle=live'), undefined).statusPending).toBe(
      false,
    );
  });

  it('keeps only live and draft as profile statuses', () => {
    expect(read('lifecycle=paused').filters.profileStatuses).toEqual([]);
    expect(read('lifecycle=draft,draft,paused').filters.profileStatuses).toEqual(['draft']);
  });

  it('ignores a malformed or impossible day, and an inverted range', () => {
    expect(read('joined_from=2026-02-30&joined_to=yesterday').filters).toMatchObject({
      from: '',
      to: '',
    });
    expect(read('joined_from=2026-12-01&joined_to=2026-11-01').filters).toMatchObject({
      from: '',
      to: '',
    });
    expect(read('joined_to=2026-11-30').filters).toMatchObject({ from: '', to: '2026-11-30' });
  });
});

describe('isJoinDay', () => {
  it('accepts a complete real day and refuses a half-typed year', () => {
    expect(isJoinDay('2026-11-01')).toBe(true);
    expect(isJoinDay('0202-11-01')).toBe(false);
    expect(isJoinDay('2026-13-01')).toBe(false);
    expect(isJoinDay('')).toBe(false);
    expect(isJoinDay(null)).toBe(false);
  });
});

describe('writeUrlFilters', () => {
  it('writes each filter and keeps other params', () => {
    const next = writeUrlFilters(new URLSearchParams('tab=x'), {
      statuses: ['new', 'active'],
      profileStatuses: ['live', 'draft'],
      from: '2026-11-01',
      to: '',
    });
    expect(next.get('tab')).toBe('x');
    expect(next.get('status')).toBe('new,active');
    expect(next.get('lifecycle')).toBe('live,draft');
    expect(next.get('joined_from')).toBe('2026-11-01');
    expect(next.has('joined_to')).toBe(false);
  });

  it('removes every filter param for no filter', () => {
    const next = writeUrlFilters(
      new URLSearchParams('status=new&lifecycle=live&joined_from=2026-11-01&joined_to=2026-11-30'),
      NO_FILTERS,
    );
    expect(next.toString()).toBe('');
  });

  it('round-trips through parseUrlFilters', () => {
    const filters = {
      statuses: ['active', 'inactive'],
      profileStatuses: ['draft' as const],
      from: '2026-10-01',
      to: '2026-10-31',
    };
    expect(read(writeUrlFilters(new URLSearchParams(), filters).toString()).filters).toEqual(
      filters,
    );
  });
});
