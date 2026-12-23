import { describe, it, expect } from 'vitest';
import { canResend, formatTime, isExchangeId, isRequestId, shortPack } from '@/lib/exchange-packs';

describe('shortPack', () => {
  it('shortens a pack URL to network/domain/item type', () => {
    expect(shortPack('https://b.example.org/schemas/blue_dot/jobs/job_posting/1.0.0/')).toBe(
      'blue_dot/jobs/job_posting',
    );
  });
  it('leaves any other text unchanged', () => {
    expect(shortPack('profile_1.0')).toBe('profile_1.0');
    expect(shortPack('')).toBe('');
  });
});

describe('isExchangeId', () => {
  it.each(['b.example.org', 'b.example.org:8443', 'a'])('accepts %s', (id) => {
    expect(isExchangeId(id)).toBe(true);
  });
  it.each(['', '../x', 'a/b', '.hidden', 'a b', 'x'.repeat(254)])('refuses %j', (id) => {
    expect(isExchangeId(id)).toBe(false);
  });
});

describe('isRequestId', () => {
  it('accepts a UUID only', () => {
    expect(isRequestId('0f8fad5b-d9cb-469f-a165-70867728950e')).toBe(true);
    expect(isRequestId('0f8fad5b')).toBe(false);
  });
});

describe('canResend', () => {
  const base = { direction: 'outgoing', state: 'pending' };
  it('applies to an outgoing pending request that was not delivered', () => {
    expect(canResend(base)).toBe(true);
    expect(canResend({ ...base, deliveredAt: 't', deliveryError: 'boom' })).toBe(true);
  });
  it('does not apply once it was delivered without error', () => {
    expect(canResend({ ...base, deliveredAt: 't' })).toBe(false);
  });
  it('applies to the answer of an incoming granted or denied request', () => {
    expect(canResend({ direction: 'incoming', state: 'granted' })).toBe(true);
    expect(canResend({ direction: 'incoming', state: 'denied', deliveryError: 'x' })).toBe(true);
  });
  it('does not apply to other directions and states', () => {
    expect(canResend({ direction: 'incoming', state: 'pending' })).toBe(false);
    expect(canResend({ direction: 'outgoing', state: 'granted' })).toBe(false);
    expect(canResend({ direction: 'outgoing', state: 'expired' })).toBe(false);
  });
});

describe('formatTime', () => {
  const format = { dateTime: (d: Date) => `formatted ${d.getUTCFullYear()}` };
  it('formats a date', () => {
    expect(formatTime(format, '2026-12-22T10:00:00Z')).toBe('formatted 2026');
  });
  it('returns text that is not a date unchanged', () => {
    expect(formatTime(format, 'yesterday')).toBe('yesterday');
  });
});
