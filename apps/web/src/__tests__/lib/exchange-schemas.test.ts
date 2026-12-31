import { describe, it, expect } from 'vitest';
import {
  ExchangeActionResultSchema,
  ExchangeEventListSchema,
  ExchangeListSchema,
  ExchangePreviewSchema,
  ExchangeRequestListSchema,
  MappingCheckSchema,
  MappingTestSchema,
  SchemaViewSchema,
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
      schemaChecks: [],
    });
  });

  it('reads a paused schema check, its null lists as empty', () => {
    const [e] = ExchangeListSchema.parse([
      {
        id: 'b',
        name: 'B',
        status: 'active',
        source: ['p'],
        requester: [],
        schemaMappings: [],
        schemaChecks: [
          {
            schemaPack: 'p',
            state: 'paused',
            reason: 'schema_changed',
            diff: {
              theirs: { added: null, removed: ['title'], retyped: null, requiredAdded: null },
            },
            checkedAt: 't',
          },
        ],
      },
    ]);
    expect(e!.schemaChecks[0]).toEqual({
      schemaPack: 'p',
      state: 'paused',
      reason: 'schema_changed',
      diff: { theirs: { added: [], removed: ['title'], retyped: [], requiredAdded: [] } },
      breaking: [],
      newerPacks: [],
      checkedAt: 't',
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

  it('reads a preview without a connection as no relationship, and one with it as sent', () => {
    const base = {
      id: 'b',
      name: 'B',
      operator: 'o',
      status: 'Active',
      revision: 1,
      keyFingerprint: 'f',
    };
    expect(ExchangePreviewSchema.parse(base).connection).toEqual({
      status: 'none',
      grantedPacks: [],
      pendingPacks: [],
    });
    expect(
      ExchangePreviewSchema.parse({
        ...base,
        connection: {
          status: 'active',
          grantedPacks: ['p'],
          pendingRequestId: 'r',
          pendingPacks: null,
        },
      }).connection,
    ).toEqual({ status: 'active', grantedPacks: ['p'], pendingRequestId: 'r', pendingPacks: [] });
  });

  it('reads an action result with or without a count', () => {
    expect(ExchangeActionResultSchema.parse({ status: 'suspended', deleted: 4 }).deleted).toBe(4);
    expect(ExchangeActionResultSchema.parse({ status: 'active' }).deleted).toBeUndefined();
  });
});

describe('mapping editor schemas', () => {
  it('reads a check with null errors as having none', () => {
    expect(MappingCheckSchema.parse({ valid: true, errors: null })).toEqual({
      valid: true,
      errors: [],
    });
    expect(
      MappingCheckSchema.parse({
        valid: false,
        format: 'yaml',
        errors: [{ message: 'm', line: 3 }],
      }),
    ).toEqual({ valid: false, format: 'yaml', errors: [{ message: 'm', line: 3 }] });
  });

  it('refuses a test whose source is neither live nor sample', () => {
    expect(
      MappingTestSchema.safeParse({ source: 'cache', input: {}, output: {}, errors: [] }).success,
    ).toBe(false);
    expect(
      MappingTestSchema.parse({ source: 'live', input: { a: 1 }, output: null, errors: null }),
    ).toMatchObject({
      source: 'live',
      errors: [],
    });
  });

  it('reads a schema with no sections or null lists', () => {
    expect(SchemaViewSchema.parse({ pack: 'p', title: 'T', sections: null, fields: null })).toEqual(
      { pack: 'p', title: 'T', sections: [], fields: [] },
    );
    const v = SchemaViewSchema.parse({
      pack: 'p',
      title: 'T',
      sections: [{ title: 'S', fields: null }],
      fields: [{ name: 'a', required: true, private: false, enum: ['x', 1, true] }],
    });
    expect(v.sections).toEqual([{ title: 'S', fields: [] }]);
    expect(v.fields[0]?.enum).toEqual(['x', 1, true]);
  });
});
