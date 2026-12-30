/**
 * Unit tests for the verification config list paging helpers (`@aggregator-dpg/api`).
 */
import { describe, expect, it } from 'vitest';
import {
  DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
} from '../interface.js';
import { decodeCursor, encodeCursor, pageSizeOf } from '../paging.js';

const ID = '00000000-0000-0000-0000-0000000000a1';

describe('pageSizeOf', () => {
  it('keeps a limit inside the allowed range', () => {
    expect(pageSizeOf(1)).toBe(1);
    expect(pageSizeOf(7)).toBe(7);
    expect(pageSizeOf(MAX_VERIFICATION_CONFIG_PAGE_SIZE)).toBe(MAX_VERIFICATION_CONFIG_PAGE_SIZE);
  });

  it('lowers a limit above the maximum to the maximum', () => {
    expect(pageSizeOf(MAX_VERIFICATION_CONFIG_PAGE_SIZE + 1)).toBe(
      MAX_VERIFICATION_CONFIG_PAGE_SIZE,
    );
  });

  it('uses the default for a limit that is not a positive integer', () => {
    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(pageSizeOf(bad)).toBe(DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE);
    }
  });
});

describe('cursor', () => {
  it('round-trips a creation time and id', () => {
    const createdAt = new Date('2026-03-04T05:06:07.089Z');
    const cursor = encodeCursor({ createdAt, id: ID });
    expect(decodeCursor(cursor)).toEqual({ createdAt, id: ID });
  });

  it('is opaque: it holds neither the id nor the time as plain text', () => {
    const cursor = encodeCursor({ createdAt: new Date('2026-03-04T05:06:07.089Z'), id: ID });
    expect(cursor).not.toContain(ID);
    expect(cursor).not.toContain('2026');
    expect(cursor).toMatch(/^[A-Za-z0-9_-]+$/);
  });

  it('rejects text that is not a cursor', () => {
    const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
    for (const bad of [
      '',
      'not-a-cursor',
      '%%%',
      b64('text'),
      b64(null),
      b64({ t: 1 }),
      b64({ id: ID }),
      b64({ t: 'yesterday', id: ID }),
      b64({ t: 1.5, id: ID }),
      b64({ t: 8.64e15 + 1, id: ID }),
      b64({ t: 1, id: 'not-a-uuid' }),
      b64({ t: 1, id: `${ID}'; DROP TABLE x; --` }),
    ]) {
      expect(decodeCursor(bad)).toBeNull();
    }
  });
});
