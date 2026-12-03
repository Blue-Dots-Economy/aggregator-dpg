/**
 * Voice campaign content schema for the api app: agent, provider and Raya start options.
 *
 * @module @aggregator-dpg/api
 */
import { z } from 'zod';

const HH_MM_REGEX = /^([01]\d|2[0-3]):[0-5]\d$/;

/** Whether `tz` is a known IANA time zone. */
function isValidTimeZone(timeZone: string): boolean {
  try {
    new Intl.DateTimeFormat('en', { timeZone });
    return true;
  } catch {
    return false;
  }
}

/** Whether both window ends are `HH:mm`. */
function hasValidTimes(schedule: { start_time: string; end_time: string }): boolean {
  return HH_MM_REGEX.test(schedule.start_time) && HH_MM_REGEX.test(schedule.end_time);
}

/** Raya's daily calling window. */
export const voiceScheduleSchema = z
  .object({
    timezone: z.string().refine(isValidTimeZone, 'must be an IANA time zone, e.g. Asia/Kolkata'),
    start_time: z.string().regex(HH_MM_REGEX, 'must be HH:mm'),
    end_time: z.string().regex(HH_MM_REGEX, 'must be HH:mm'),
    days: z
      .array(z.number().int().min(1).max(7))
      .min(1)
      .refine((days) => new Set(days).size === days.length, 'days must not repeat'),
  })
  .strict()
  .refine((schedule) => !hasValidTimes(schedule) || schedule.start_time < schedule.end_time, {
    message: 'end_time must be after start_time',
    path: ['end_time'],
  });

/**
 * Schema for the voice campaign request content.
 *
 * Accepts an agent id, action (`dispatch` only), optional provider, batch name,
 * variables, and Raya start options. Rejects unknown keys.
 */
export const voiceContentSchema = z
  .object({
    action: z.enum(['dispatch']).default('dispatch'),
    provider: z.enum(['raya']).optional(),
    agent_id: z.string().min(1),
    batch_name: z.string().min(1).max(200).optional(),
    variables: z.array(z.string().min(1)).optional(),
    // Raya start passthrough — forwarded verbatim, never defaulted:
    schedule: voiceScheduleSchema,
    max_retries: z.number().int().nonnegative(),
    retry_after_hrs: z.number().nonnegative(),
    max_concurrent_calls: z.number().int().positive().optional(),
    selected_statuses: z.array(z.string()).optional(),
  })
  .strict();

/** Inferred type from {@link voiceContentSchema}. */
export type VoiceContent = z.infer<typeof voiceContentSchema>;

const START_KEYS = [
  'schedule',
  'max_retries',
  'retry_after_hrs',
  'max_concurrent_calls',
  'selected_statuses',
] as const;

/**
 * Extracts the Raya start options that were supplied, unchanged and without defaults.
 *
 * @param c - The parsed voice content.
 * @returns Record with only the supplied passthrough keys.
 */
export function voiceStartOptions(c: VoiceContent): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of START_KEYS) if (c[k] !== undefined) out[k] = c[k];
  return out;
}
