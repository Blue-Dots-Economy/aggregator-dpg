/**
 * Unit tests for the place search per-IP limit and daily cap (#1232).
 */
import { describe, it, expect, vi } from 'vitest';
import {
  _resetGeoBudgetWarning,
  admitGeoCall,
  type CounterStore,
} from '@/lib/geo/geo-budget.server';
import { logger } from '@/lib/logger';

/** In-memory stand-in for the Redis counters. */
class CounterFake implements CounterStore {
  readonly counts = new Map<string, number>();
  readonly ttls = new Map<string, number>();
  incr(key: string): Promise<number> {
    const next = (this.counts.get(key) ?? 0) + 1;
    this.counts.set(key, next);
    return Promise.resolve(next);
  }
  expire(key: string, seconds: number): Promise<number> {
    this.ttls.set(key, seconds);
    return Promise.resolve(1);
  }
}

const NOW = new Date('2026-12-04T10:00:30Z');

describe('admitGeoCall', () => {
  it('limits each IP per minute, without counting the refused call against the day', async () => {
    const store = new CounterFake();
    const limits = { perMinute: 2, dailyCap: 100 };

    expect(await admitGeoCall(store, '1.2.3.4', limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, '1.2.3.4', limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, '1.2.3.4', limits, NOW)).toBe('rate_limited');
    expect(await admitGeoCall(store, '5.6.7.8', limits, NOW)).toBe('ok');
    expect(store.counts.get('geo:cap:2026-12-04')).toBe(3);
    expect(store.ttls.get('geo:cap:2026-12-04')).toBe(172_800);
  });

  it('refuses once the daily cap is spent', async () => {
    const store = new CounterFake();
    const limits = { perMinute: 100, dailyCap: 1 };

    expect(await admitGeoCall(store, 'a', limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, 'b', limits, NOW)).toBe('cap_reached');
  });

  it('skips the per-IP limit without a trusted IP, warning once, but keeps the daily cap', async () => {
    _resetGeoBudgetWarning();
    const warn = vi.spyOn(logger, 'warn').mockImplementation(() => {});
    const store = new CounterFake();
    const limits = { perMinute: 1, dailyCap: 3 };

    expect(await admitGeoCall(store, undefined, limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, undefined, limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, undefined, limits, NOW)).toBe('ok');
    expect(await admitGeoCall(store, undefined, limits, NOW)).toBe('cap_reached');
    expect([...store.counts.keys()].some((k) => k.startsWith('geo:rl:'))).toBe(false);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });

  it('lets the call through when Redis fails', async () => {
    const broken: CounterStore = {
      incr: () => Promise.reject(new Error('down')),
      expire: () => Promise.resolve(0),
    };
    expect(await admitGeoCall(broken, 'a', { perMinute: 1, dailyCap: 1 }, NOW)).toBe('ok');
  });

  it('applies no daily cap when dailyCap is unset', async () => {
    const store = new CounterFake();
    for (let i = 0; i < 5; i++) {
      expect(await admitGeoCall(store, `ip-${i}`, { perMinute: 10 }, NOW)).toBe('ok');
    }
  });
});
