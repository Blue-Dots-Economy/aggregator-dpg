/**
 * Page size and cursor helpers shared by the verification config stores, in
 * `@aggregator-dpg/api`.
 *
 * A cursor names the last config of a page by creation time (milliseconds)
 * and id. It is base64url JSON and callers treat it as opaque.
 */

import { z } from 'zod';
import {
  DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
} from './interface.js';
import { isUuid } from './ids.js';

/** Largest millisecond timestamp a JavaScript `Date` can hold. */
const MAX_DATE_MS = 8.64e15;

const CursorSchema = z.object({
  /** Creation time of the last config of the page, in epoch milliseconds. */
  t: z.number().int().min(-MAX_DATE_MS).max(MAX_DATE_MS),
  /** Id of the last config of the page. */
  id: z.string().refine(isUuid),
});

/** The position a cursor names: the last config of the previous page. */
export interface CursorPosition {
  createdAt: Date;
  id: string;
}

/**
 * Resolves the page size of a list call.
 *
 * @param limit - The requested size.
 * @returns `limit`, lowered to the maximum; the default when `limit` is not a positive integer.
 */
export function pageSizeOf(limit: number): number {
  if (!Number.isInteger(limit) || limit < 1) return DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE;
  return Math.min(limit, MAX_VERIFICATION_CONFIG_PAGE_SIZE);
}

/**
 * Encodes the position after which the next page starts.
 *
 * @param position - Creation time and id of the last config of the page.
 * @returns The cursor text.
 */
export function encodeCursor(position: CursorPosition): string {
  const body = { t: position.createdAt.getTime(), id: position.id };
  return Buffer.from(JSON.stringify(body), 'utf8').toString('base64url');
}

/**
 * Decodes a cursor made by {@link encodeCursor}.
 *
 * @param cursor - Cursor text from a caller.
 * @returns The position, or `null` when the text is not a cursor.
 */
export function decodeCursor(cursor: string): CursorPosition | null {
  let json: unknown;
  try {
    json = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    // Any text that is not base64url JSON is reported as "not a cursor".
    return null;
  }
  const parsed = CursorSchema.safeParse(json);
  if (!parsed.success) return null;
  return { createdAt: new Date(parsed.data.t), id: parsed.data.id };
}
