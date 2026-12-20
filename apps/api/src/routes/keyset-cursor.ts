/**
 * Opaque keyset cursors for newest-first lists (api app). A cursor is the
 * base64url JSON of the last row's creation time and id, so a client can only
 * pass it back, never build one.
 */
import { httpError } from '../errors/http-error.js';

/** Keyset position in a newest-first list: the last row seen. */
export interface CreatedCursor {
  createdAt: Date;
  id: string;
}

/** Encodes the position after `c` as an opaque cursor. */
export function encodeCreatedCursor(c: CreatedCursor): string {
  return Buffer.from(JSON.stringify({ c: c.createdAt.toISOString(), i: c.id })).toString(
    'base64url',
  );
}

/**
 * Decodes a cursor made by {@link encodeCreatedCursor}.
 *
 * @throws {HttpError} SCHEMA_VALIDATION when the cursor is malformed.
 */
export function decodeCreatedCursor(cursor: string): CreatedCursor {
  const bad = () =>
    httpError('SCHEMA_VALIDATION', { detail: 'cursor is invalid', fields: { field: 'cursor' } });
  let v: unknown;
  try {
    v = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8'));
  } catch {
    throw bad();
  }
  if (typeof v !== 'object' || v === null || !('c' in v) || !('i' in v)) throw bad();
  if (typeof v.c !== 'string' || typeof v.i !== 'string') throw bad();
  const createdAt = new Date(v.c);
  if (Number.isNaN(createdAt.getTime())) throw bad();
  return { createdAt, id: v.i };
}

/**
 * Builds the `next_cursor` for a page read with one extra row.
 *
 * @param rows - The rows read, at most `limit + 1`.
 * @returns The rows to return and the cursor after them; no cursor on the last page.
 */
export function keysetPage<T extends { createdAt: Date; id: string }>(
  rows: T[],
  limit: number,
): { rows: T[]; nextCursor: string | undefined } {
  if (rows.length <= limit) return { rows, nextCursor: undefined };
  const page = rows.slice(0, limit);
  const last = page[page.length - 1];
  return { rows: page, nextCursor: last ? encodeCreatedCursor(last) : undefined };
}

/**
 * Reads where a page starts from its query: a cursor, or (deprecated) an offset.
 *
 * @returns The keyset position, or `undefined` for the first page or an offset page.
 * @throws {HttpError} SCHEMA_VALIDATION when both are given or the cursor is malformed.
 */
export function pageStart(
  cursor: string | undefined,
  offset: number | undefined,
): CreatedCursor | undefined {
  if (cursor === undefined) return undefined;
  if (offset !== undefined) {
    throw httpError('SCHEMA_VALIDATION', {
      detail: 'cursor and offset cannot be combined',
      fields: { field: 'offset' },
    });
  }
  return decodeCreatedCursor(cursor);
}
