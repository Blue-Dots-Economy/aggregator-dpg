import { describe, it, expect } from 'vitest';
import {
  MAPPING_INVALID_CODE,
  detectMappingFormat,
  formatJson,
  mappingProblems,
  parseSample,
  refusedPacks,
  showRecord,
} from '@/lib/exchange-mapping';

describe('detectMappingFormat', () => {
  it.each([
    ['{"a":1}', 'json'],
    ['  \n [1]', 'json'],
    ['request: $\nrequired: []', 'yaml'],
    ['- a', 'yaml'],
    ['', null],
    ['   \n', null],
  ] as const)('reads %j as %s', (text, format) => {
    expect(detectMappingFormat(text)).toBe(format);
  });
});

describe('formatJson', () => {
  it('re-indents with two spaces and ends with a newline', () => {
    expect(formatJson('{"a":{"b":1}}')).toEqual({
      ok: true,
      text: '{\n  "a": {\n    "b": 1\n  }\n}\n',
    });
  });

  it('gives the parser message for text that is not JSON', () => {
    const r = formatJson('{"a":');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.message.length).toBeGreaterThan(0);
  });
});

describe('parseSample', () => {
  it('accepts a JSON object', () => {
    expect(parseSample('{"id": 7}')).toEqual({ ok: true, record: { id: 7 } });
  });

  it.each(['[1]', '7', 'null', '"x"', '{', ''])('refuses %j', (text) => {
    expect(parseSample(text)).toEqual({ ok: false });
  });
});

describe('showRecord', () => {
  it('indents a value and shows nothing for no value', () => {
    expect(showRecord({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(showRecord(undefined)).toBe('');
  });
});

describe('mappingProblems', () => {
  it('reads the listed problems of a refused mapping, skipping malformed ones', () => {
    const r = {
      error: {
        code: MAPPING_INVALID_CODE,
        fields: { errors: [{ message: 'bad', line: 2 }, { nope: 1 }, { message: 'x' }] },
      },
    };
    expect(mappingProblems(r)).toEqual([{ message: 'bad', line: 2 }, { message: 'x' }]);
  });

  it('is empty when a refused mapping lists none', () => {
    expect(mappingProblems({ error: { code: MAPPING_INVALID_CODE } })).toEqual([]);
    expect(
      mappingProblems({ error: { code: MAPPING_INVALID_CODE, fields: { errors: 'x' } } }),
    ).toEqual([]);
  });

  it('is null for any other failure', () => {
    expect(mappingProblems({ error: { code: 'EXCHANGE_BAD_REQUEST' } })).toBeNull();
    expect(mappingProblems({ error: {} })).toBeNull();
  });
});

describe('refusedPacks', () => {
  it('lists the packs a refused connect names', () => {
    expect(refusedPacks({ error: { fields: { packs: ['a', 'b'] } } })).toEqual(['a', 'b']);
  });

  it('is empty when there are none or the list is malformed', () => {
    expect(refusedPacks({ error: {} })).toEqual([]);
    expect(refusedPacks({ error: { fields: { packs: 'x' } } })).toEqual([]);
    expect(refusedPacks({ error: { fields: { packs: ['a', 1] } } })).toEqual(['a']);
  });
});
