import { describe, it, expect } from 'vitest';
import {
  ExchangeActionResultSchema,
  ExchangeEventListSchema,
  ExchangeListSchema,
  ExchangePreviewSchema,
  ExchangeRequestListSchema,
} from '@/lib/exchange-schemas';

describe('exchange schemas', () => {
  it('reads a null list as empty', () => {
    expect(ExchangeListSchema.parse(null)).toEqual([]);
    expect(ExchangeRequestListSchema.parse(null)).toEqual([]);
    expect(ExchangeEventListSchema.parse(null)).toEqual([]);
  });

  it('reads an exchange with null lists and without optional fields', () => {
    const [e] = ExchangeListSchema.parse([
      {
        id: 'b',
        name: 'B',
        status: 'active',
        source: null,
        requester: ['p'],
        schemaMappings: null,
      },
    ]);
    expect(e).toEqual({
      id: 'b',
      name: 'B',
      status: 'active',
      source: [],
      requester: ['p'],
      schemaMappings: [],
    });
  });

  it('keeps the revision, fingerprint and mappings of an exchange', () => {
    const [e] = ExchangeListSchema.parse([
      {
        id: 'b',
        name: 'B',
        status: 'active',
        source: ['p'],
        requester: [],
        schemaMappings: [{ schemaPack: 'p', mapTo: 'q', mapping: 'https://m' }],
        descriptorRevision: 3,
        keyFingerprint: 'ab:cd',
      },
    ]);
    expect(e?.descriptorRevision).toBe(3);
    expect(e?.keyFingerprint).toBe('ab:cd');
    expect(e?.schemaMappings).toEqual([{ schemaPack: 'p', mapTo: 'q', mapping: 'https://m' }]);
  });

  it('reads a request and an event', () => {
    const [r] = ExchangeRequestListSchema.parse([
      {
        requestId: 'r',
        peer: 'b',
        direction: 'incoming',
        state: 'pending',
        schemaPacks: ['p'],
        grantedPacks: null,
        mappings: [],
        issuedAt: 'i',
        expiresAt: 'e',
      },
    ]);
    expect(r?.grantedPacks).toEqual([]);
    const [ev] = ExchangeEventListSchema.parse([
      { exchangeId: 'b', action: 'request_received', actor: 'peer', result: 'ok', time: 't' },
    ]);
    expect(ev?.action).toBe('request_received');
  });

  it('refuses a preview without a fingerprint', () => {
    expect(
      ExchangePreviewSchema.safeParse({
        id: 'b',
        name: 'B',
        operator: 'o',
        status: 'Active',
        revision: 1,
      }).success,
    ).toBe(false);
  });

  it('reads an action result with or without a count', () => {
    expect(ExchangeActionResultSchema.parse({ status: 'suspended', deleted: 4 }).deleted).toBe(4);
    expect(ExchangeActionResultSchema.parse({ status: 'active' }).deleted).toBeUndefined();
  });
});
