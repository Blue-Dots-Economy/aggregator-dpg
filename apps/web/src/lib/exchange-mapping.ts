/**
 * Helpers for the mapping editor on the Exchange pages (client-safe, no I/O).
 *
 * @module apps/web/src/lib/exchange-mapping
 */

import type { ConsoleError } from './console-client';
import { MappingProblemSchema, type MappingProblem } from './exchange-schemas';

/** The API's error code for a mapping the Adapter refused; its `fields.errors` lists the problems. */
export const MAPPING_INVALID_CODE = 'EXCHANGE_MAPPING_INVALID';

/** The API's error code for a test with no live record and no sample. */
export const NO_SAMPLE_CODE = 'EXCHANGE_NO_SAMPLE';

/** The API's error codes for a connect that names packs already granted, or already in a pending request; `fields.packs` lists them. */
export const PACKS_ALREADY_GRANTED_CODE = 'EXCHANGE_PACKS_ALREADY_GRANTED';
export const REQUEST_PENDING_CODE = 'EXCHANGE_REQUEST_PENDING';

/** The API's error code for a change to a request that is not our pending one. */
export const NOT_PENDING_CODE = 'EXCHANGE_NOT_PENDING';

/**
 * Reads the packs a refused connect names.
 *
 * @param r - The failed result.
 * @returns The pack URLs in `fields.packs`; empty when there are none.
 */
export function refusedPacks(r: { error: ConsoleError }): string[] {
  const list = r.error.fields?.packs;
  return Array.isArray(list) ? list.filter((p): p is string => typeof p === 'string') : [];
}

/** What a mapping's text looks like. */
export type MappingFormat = 'json' | 'yaml';

/**
 * Guesses the format of a mapping's text: JSON when it starts with `{` or `[`, else YAML.
 *
 * @param text - The editor's text.
 * @returns The format, or null when the text is blank.
 */
export function detectMappingFormat(text: string): MappingFormat | null {
  const s = text.trimStart();
  if (s === '') return null;
  return s.startsWith('{') || s.startsWith('[') ? 'json' : 'yaml';
}

/** The outcome of {@link formatJson}. */
export type FormatResult = { ok: true; text: string } | { ok: false; message: string };

/**
 * Re-indents JSON text with two spaces.
 *
 * @param text - JSON text.
 * @returns The new text, or the parser's message when it is not valid JSON.
 */
export function formatJson(text: string): FormatResult {
  try {
    return { ok: true, text: `${JSON.stringify(JSON.parse(text), null, 2)}\n` };
  } catch (e) {
    return { ok: false, message: e instanceof Error ? e.message : String(e) };
  }
}

/** The outcome of {@link parseSample}. */
export type SampleResult = { ok: true; record: Record<string, unknown> } | { ok: false };

/**
 * Reads a pasted sample record: JSON that is an object.
 *
 * @param text - The pasted text.
 * @returns The record, or `{ ok: false }` for anything else.
 */
export function parseSample(text: string): SampleResult {
  try {
    const value: unknown = JSON.parse(text);
    if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
      return { ok: true, record: Object.fromEntries(Object.entries(value)) };
    }
  } catch {
    // Not JSON: falls through to the refusal.
  }
  return { ok: false };
}

/**
 * Shows a record or its conversion as indented JSON.
 *
 * @param value - Any JSON value.
 * @returns The text; empty when there is no value.
 */
export function showRecord(value: unknown): string {
  return JSON.stringify(value, null, 2) ?? '';
}

/**
 * Reads the problems of a refused mapping from a failed call.
 *
 * @param r - The failed result.
 * @returns The problems when the API refused the mapping (empty if it listed none); null for any other failure.
 */
export function mappingProblems(r: { error: ConsoleError }): MappingProblem[] | null {
  if (r.error.code !== MAPPING_INVALID_CODE) return null;
  const list = r.error.fields?.errors;
  if (!Array.isArray(list)) return [];
  return list.flatMap((item) => {
    const p = MappingProblemSchema.safeParse(item);
    return p.success ? [p.data] : [];
  });
}
