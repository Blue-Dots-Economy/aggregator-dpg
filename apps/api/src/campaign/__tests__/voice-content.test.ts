/**
 * Unit tests for the voice campaign content schema.
 *
 * @module @aggregator-dpg/api
 */
import { describe, it, expect } from 'vitest';
import { voiceContentSchema, voiceStartOptions } from '../voice-content.js';

const SCHEDULE = {
  timezone: 'Asia/Kolkata',
  start_time: '09:00',
  end_time: '18:00',
  days: [1, 2, 3, 4, 5],
};

/** Minimal valid content. */
const BASE = { agent_id: 'agent-123', schedule: SCHEDULE, max_retries: 0, retry_after_hrs: 1 };

/** The `path`s of the issues a rejected content produces. */
function issuePaths(content: unknown): string[] {
  const res = voiceContentSchema.safeParse(content);
  return res.success ? [] : res.error.issues.map((i) => i.path.join('.'));
}

describe('voiceContentSchema', () => {
  it('parses the minimal content and defaults action to "dispatch"', () => {
    const parsed = voiceContentSchema.parse(BASE);
    expect(parsed).toEqual({ ...BASE, action: 'dispatch' });
    expect(parsed.provider).toBeUndefined();
    expect(parsed.batch_name).toBeUndefined();
    expect(parsed.variables).toBeUndefined();
  });

  it('rejects action values other than "dispatch"', () => {
    expect(issuePaths({ ...BASE, action: 'other' })).toEqual(['action']);
  });

  it.each([['agent_id'], ['schedule'], ['max_retries'], ['retry_after_hrs']])(
    'rejects content without %s, naming the field',
    (field) => {
      const content: Record<string, unknown> = { ...BASE };
      delete content[field];
      expect(issuePaths(content)).toEqual([field]);
    },
  );

  it('rejects empty agent_id', () => {
    expect(issuePaths({ ...BASE, agent_id: '' })).toEqual(['agent_id']);
  });

  it('accepts provider "raya" and rejects others', () => {
    expect(voiceContentSchema.parse({ ...BASE, provider: 'raya' }).provider).toBe('raya');
    expect(issuePaths({ ...BASE, provider: 'unknown' })).toEqual(['provider']);
  });

  it('checks batch_name length 1-200', () => {
    expect(voiceContentSchema.parse({ ...BASE, batch_name: 'my batch' }).batch_name).toBe(
      'my batch',
    );
    expect(issuePaths({ ...BASE, batch_name: '' })).toEqual(['batch_name']);
    expect(issuePaths({ ...BASE, batch_name: 'x'.repeat(201) })).toEqual(['batch_name']);
  });

  it('accepts variables and rejects empty names', () => {
    expect(voiceContentSchema.parse({ ...BASE, variables: ['a', 'b'] }).variables).toEqual([
      'a',
      'b',
    ]);
    expect(issuePaths({ ...BASE, variables: ['a', ''] })).toEqual(['variables.1']);
  });

  it('checks max_retries is a non-negative integer', () => {
    expect(voiceContentSchema.parse({ ...BASE, max_retries: 3 }).max_retries).toBe(3);
    expect(issuePaths({ ...BASE, max_retries: -1 })).toEqual(['max_retries']);
    expect(issuePaths({ ...BASE, max_retries: 3.5 })).toEqual(['max_retries']);
  });

  it('checks retry_after_hrs is non-negative', () => {
    expect(voiceContentSchema.parse({ ...BASE, retry_after_hrs: 2.5 }).retry_after_hrs).toBe(2.5);
    expect(issuePaths({ ...BASE, retry_after_hrs: -1 })).toEqual(['retry_after_hrs']);
  });

  it('checks max_concurrent_calls is a positive integer', () => {
    expect(
      voiceContentSchema.parse({ ...BASE, max_concurrent_calls: 10 }).max_concurrent_calls,
    ).toBe(10);
    expect(issuePaths({ ...BASE, max_concurrent_calls: 0 })).toEqual(['max_concurrent_calls']);
    expect(issuePaths({ ...BASE, max_concurrent_calls: 10.5 })).toEqual(['max_concurrent_calls']);
  });

  it('accepts selected_statuses', () => {
    expect(
      voiceContentSchema.parse({ ...BASE, selected_statuses: ['Pending'] }).selected_statuses,
    ).toEqual(['Pending']);
  });

  it('rejects unknown top-level keys (strict envelope)', () => {
    expect(issuePaths({ ...BASE, unknown_field: 'x' })).toEqual(['']);
  });

  describe('schedule', () => {
    const withSchedule = (patch: Record<string, unknown>) => ({
      ...BASE,
      schedule: { ...SCHEDULE, ...patch },
    });

    it('rejects an unknown time zone', () => {
      expect(issuePaths(withSchedule({ timezone: 'Mars/Olympus' }))).toEqual(['schedule.timezone']);
    });

    it.each([['9:00'], ['24:00'], ['09:60'], ['0900']])('rejects start_time %s', (t) => {
      expect(issuePaths(withSchedule({ start_time: t }))).toEqual(['schedule.start_time']);
    });

    it('rejects an end_time not after start_time', () => {
      expect(issuePaths(withSchedule({ start_time: '18:00', end_time: '09:00' }))).toEqual([
        'schedule.end_time',
      ]);
      expect(issuePaths(withSchedule({ start_time: '09:00', end_time: '09:00' }))).toEqual([
        'schedule.end_time',
      ]);
    });

    it.each([[[]], [[0]], [[8]], [[1, 1]], [[1.5]]])('rejects days %j', (days) => {
      expect(issuePaths(withSchedule({ days })).every((p) => p.startsWith('schedule.days'))).toBe(
        true,
      );
      expect(issuePaths(withSchedule({ days }))).not.toEqual([]);
    });

    it('rejects unknown schedule keys', () => {
      expect(issuePaths(withSchedule({ date: '2026-08-26' }))).toEqual(['schedule']);
    });

    it('accepts a full-day, every-day window', () => {
      const full = { start_time: '00:00', end_time: '23:59', days: [1, 2, 3, 4, 5, 6, 7] };
      expect(voiceContentSchema.parse(withSchedule(full)).schedule).toEqual({
        ...SCHEDULE,
        ...full,
      });
    });
  });
});

describe('voiceStartOptions', () => {
  it('returns the required start options', () => {
    expect(voiceStartOptions(voiceContentSchema.parse(BASE))).toEqual({
      schedule: SCHEDULE,
      max_retries: 0,
      retry_after_hrs: 1,
    });
  });

  it('adds the optional start options when supplied', () => {
    const content = voiceContentSchema.parse({
      ...BASE,
      max_concurrent_calls: 5,
      selected_statuses: ['Pending'],
    });
    expect(voiceStartOptions(content)).toEqual({
      schedule: SCHEDULE,
      max_retries: 0,
      retry_after_hrs: 1,
      max_concurrent_calls: 5,
      selected_statuses: ['Pending'],
    });
  });

  it('ignores fields that are not start options', () => {
    const options = voiceStartOptions(
      voiceContentSchema.parse({
        ...BASE,
        provider: 'raya',
        batch_name: 'batch-1',
        variables: ['var1'],
      }),
    );
    for (const k of ['agent_id', 'action', 'provider', 'batch_name', 'variables']) {
      expect(options).not.toHaveProperty(k);
    }
  });
});
