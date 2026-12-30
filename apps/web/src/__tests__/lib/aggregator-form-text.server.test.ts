/**
 * Unit tests for the aggregator form translation helper (signals-dpg#809):
 * text replacement, file merging across config levels, and the fallbacks.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import path from 'node:path';

const { readFile } = vi.hoisted(() => ({ readFile: vi.fn() }));
const { existsSync } = vi.hoisted(() => ({ existsSync: vi.fn() }));
const { getLocale } = vi.hoisted(() => ({ getLocale: vi.fn() }));
const { loggerWarn } = vi.hoisted(() => ({ loggerWarn: vi.fn() }));

vi.mock('node:fs/promises', () => ({ readFile, default: { readFile } }));
vi.mock('node:fs', () => ({ existsSync, default: { existsSync } }));
vi.mock('next-intl/server', () => ({ getLocale }));
vi.mock('@/lib/config-paths', () => ({
  aggregatorConfigRoots: () => ['/repo/config'],
  aggregatorSchemaRelPaths: (file: string) => [
    path.join('blue_dot', 'ka-dhwd', 'schemas', 'aggregator', file),
    path.join('blue_dot', 'schemas', 'aggregator', file),
    path.join('schemas', 'aggregator', file),
  ],
}));
vi.mock('@/lib/logger', () => ({
  logger: { warn: loggerWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  loadFormText,
  localiseFormPair,
  translateFormText,
} from '@/lib/aggregator-form-text.server';

/** Serves locale files from a map of absolute path → JSON body. */
function serveFiles(files: Record<string, unknown>) {
  existsSync.mockImplementation((p: string) => p in files);
  readFile.mockImplementation(async (p: string) => {
    const body = files[p];
    return typeof body === 'string' ? body : JSON.stringify(body);
  });
}

const SCHEMA = {
  type: 'object',
  title: 'Registration',
  properties: {
    name: { type: 'string', title: 'Organisation Name', 'x-error-message': 'Enter a name' },
    kind: {
      type: 'string',
      title: 'Type',
      oneOf: [
        { const: 'ngo', title: 'NGO' },
        { const: 'gov', title: 'Government' },
      ],
    },
  },
};
const UI = {
  name: { 'ui:placeholder': 'e.g. Enable India' },
  kind: { 'ui:enumNames': ['NGO', 'Government'] },
  locations: { 'ui:options': { itemLabel: 'Location' } },
};

describe('translateFormText', () => {
  const text = {
    Registration: 'पंजीकरण',
    'Organisation Name': 'संगठन का नाम',
    'Enter a name': 'नाम दर्ज करें',
    Government: 'सरकारी',
    'e.g. Enable India': 'उदा. Enable India',
    Location: 'स्थान',
  };

  it('translates titles, hints, placeholders, option names and item labels', () => {
    expect(translateFormText(SCHEMA, text)).toEqual({
      type: 'object',
      title: 'पंजीकरण',
      properties: {
        name: { type: 'string', title: 'संगठन का नाम', 'x-error-message': 'नाम दर्ज करें' },
        kind: {
          type: 'string',
          title: 'Type',
          oneOf: [
            { const: 'ngo', title: 'NGO' },
            { const: 'gov', title: 'सरकारी' },
          ],
        },
      },
    });
    expect(translateFormText(UI, text)).toEqual({
      name: { 'ui:placeholder': 'उदा. Enable India' },
      kind: { 'ui:enumNames': ['NGO', 'सरकारी'] },
      locations: { 'ui:options': { itemLabel: 'स्थान' } },
    });
  });

  it('never changes stored values or the input', () => {
    const before = structuredClone(SCHEMA);
    const out = translateFormText(SCHEMA, { ngo: 'X', gov: 'Y', object: 'Z' });
    expect(out).toEqual(SCHEMA);
    expect(SCHEMA).toEqual(before);
  });
});

describe('loadFormText', () => {
  beforeEach(() => {
    loggerWarn.mockReset();
  });

  it('merges the default, network and brand files, the most specific winning', async () => {
    serveFiles({
      '/repo/config/schemas/aggregator/locales/hi.json': {
        text: { A: 'डिफ़ॉल्ट', B: 'डिफ़ॉल्ट-B' },
      },
      '/repo/config/blue_dot/schemas/aggregator/locales/hi.json': { text: { A: 'नेटवर्क' } },
      '/repo/config/blue_dot/ka-dhwd/schemas/aggregator/locales/hi.json': {
        _review: { pending: ['/text'] },
        text: { C: 'ब्रांड', D: '  ' },
      },
    });
    expect(await loadFormText('hi')).toEqual({ A: 'नेटवर्क', B: 'डिफ़ॉल्ट-B', C: 'ब्रांड' });
  });

  it('returns nothing for English or a malformed code, without reading files', async () => {
    serveFiles({});
    expect(await loadFormText('en')).toEqual({});
    expect(await loadFormText('../hi')).toEqual({});
    expect(readFile).not.toHaveBeenCalledWith(expect.stringContaining('..'), expect.anything());
  });

  it('skips a broken file with a warning', async () => {
    serveFiles({
      '/repo/config/schemas/aggregator/locales/kn.json': '{ broken',
      '/repo/config/blue_dot/schemas/aggregator/locales/kn.json': { text: { A: 'ಎ' } },
    });
    expect(await loadFormText('kn')).toEqual({ A: 'ಎ' });
    expect(loggerWarn).toHaveBeenCalledWith(expect.objectContaining({ operation: 'loadFormText' }));
  });
});

describe('localiseFormPair', () => {
  it('translates both files into the UI language', async () => {
    getLocale.mockResolvedValue('hi');
    serveFiles({
      '/repo/config/schemas/aggregator/locales/hi.json': {
        text: { 'Organisation Name': 'संगठन का नाम', 'e.g. Enable India': 'उदा. Enable India' },
      },
    });
    const out = await localiseFormPair({ schema: SCHEMA, uiSchema: UI });
    expect(out.schema.properties?.['name']).toMatchObject({ title: 'संगठन का नाम' });
    expect(out.uiSchema['name']).toEqual({ 'ui:placeholder': 'उदा. Enable India' });
  });

  it('returns the form unchanged in English or outside a request', async () => {
    const pair = { schema: SCHEMA, uiSchema: UI };
    getLocale.mockResolvedValue('en');
    expect(await localiseFormPair(pair)).toBe(pair);
    getLocale.mockRejectedValue(new Error('no request scope'));
    expect(await localiseFormPair(pair)).toBe(pair);
  });
});
