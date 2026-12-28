import { describe, it, expect } from 'vitest';
import {
  connectedSince,
  eventKind,
  fileName,
  humaniseAction,
  packLabel,
  shortFingerprint,
  ttlParts,
} from '@/lib/exchange-packs';

describe('packLabel', () => {
  it('reads domain, item type and version from the path', () => {
    expect(packLabel('https://b.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/')).toBe(
      'Jobs · Job posting 1.0.0',
    );
  });

  it('takes the version from the item type when it carries one', () => {
    expect(
      packLabel('https://b.example.org/schemas/blue_dot/provider/job_posting_1.0/1.0.0/'),
    ).toBe('Provider · Job posting 1.0');
  });

  it('returns a URL that is not a pack URL unchanged', () => {
    expect(packLabel('blue_dot/provider/job_posting_1.0')).toBe(
      'blue_dot/provider/job_posting_1.0',
    );
  });
});

describe('fileName', () => {
  it('is the last path segment, without query or fragment', () => {
    expect(fileName('https://a.example.org/mappings/b/job_posting-2026.json?x=1#y')).toBe(
      'job_posting-2026.json',
    );
  });

  it('returns what has no path unchanged', () => {
    expect(fileName('plain')).toBe('plain');
    expect(fileName('')).toBe('');
  });
});

describe('shortFingerprint', () => {
  it('keeps the first 6 and last 4 characters of a long value', () => {
    expect(
      shortFingerprint('dde0c5178eab871009f624e12ff49ab3969211fbf9642fe77e4d524a62994a0a'),
    ).toBe('dde0c5…4a0a');
  });

  it('leaves a short value alone', () => {
    expect(shortFingerprint('AB:CD:EF')).toBe('AB:CD:EF');
  });
});

describe('ttlParts', () => {
  it.each([
    [86400, 'day', 1],
    [7200, 'hour', 2],
    [180, 'minute', 3],
    [45, 'second', 45],
    [3601, 'second', 3601],
  ])('%i seconds is %i of %s', (seconds, unit, count) => {
    expect(ttlParts(seconds)).toEqual({ unit, count });
  });
});

describe("the other exchange's answer", () => {
  it('reads accepted_received with no granted packs as a rejection', () => {
    expect(eventKind('accepted_received', [])?.key).toBe('denied_received');
    expect(eventKind('accepted_received', null)?.key).toBe('denied_received');
    expect(eventKind('accepted_received', ['https://b/p.yaml'])?.key).toBe('accepted_received');
  });

  it('labels resend and publish', () => {
    expect(eventKind('resend')?.key).toBe('resend');
    expect(eventKind('publish')?.key).toBe('publish');
  });

  it('does not count a refusal as connected', () => {
    const refusal = {
      action: 'accepted_received',
      result: 'ok',
      time: '2026-12-28T10:00:00Z',
      schemaPacks: [],
    };
    const grant = {
      action: 'accepted_received',
      result: 'ok',
      time: '2026-12-28T11:00:00Z',
      schemaPacks: ['https://b/p.yaml'],
    };
    expect(connectedSince([refusal])).toBeNull();
    expect(connectedSince([refusal, grant])).toBe('2026-12-28T11:00:00Z');
  });
});

describe('eventKind and humaniseAction', () => {
  it('knows the actions of the history', () => {
    expect(eventKind('accepted_received')?.key).toBe('accepted_received');
    expect(eventKind('connect')?.key).toBe('connect');
    expect(eventKind('delete')?.key).toBe('remove');
  });

  it('does not know others, and humanises them', () => {
    expect(eventKind('something_new')).toBeNull();
    expect(humaniseAction('something_new')).toBe('Something new');
  });
});

describe('connectedSince', () => {
  // An approval carries the packs granted (a refusal grants none).
  const ev = (action: string, time: string, result = 'ok') => ({
    action,
    time,
    result,
    schemaPacks: ['https://b.example.org/p.yaml'],
  });

  it('is the earliest successful accept or approve', () => {
    expect(
      connectedSince([
        ev('accepted_received', '2026-12-28T11:19:00Z'),
        ev('accepted_received', '2026-12-28T11:14:00Z', 'failed'),
        ev('accepted_received', '2026-12-28T11:14:30Z'),
        ev('connect', '2026-12-28T11:09:00Z'),
      ]),
    ).toBe('2026-12-28T11:14:30Z');
  });

  it('falls back to the earliest successful connect', () => {
    expect(connectedSince([ev('connect', '2026-12-28T11:09:00Z')])).toBe('2026-12-28T11:09:00Z');
  });

  it('is null when nothing succeeded', () => {
    expect(connectedSince([ev('accepted_received', 't', 'failed'), ev('suspend', 't')])).toBeNull();
    expect(connectedSince([])).toBeNull();
  });
});
