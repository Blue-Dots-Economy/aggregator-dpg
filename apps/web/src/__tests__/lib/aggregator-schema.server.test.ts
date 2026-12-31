import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import path from 'node:path';

const readFileMock = vi.fn();
vi.mock('node:fs/promises', () => ({
  readFile: readFileMock,
  default: { readFile: readFileMock },
}));

const getLocaleMock = vi.fn(async () => 'en');
vi.mock('next-intl/server', () => ({ getLocale: getLocaleMock }));

const { resolveAggregatorSchemaPath, patchTypeFromNetwork, loadRegistrationSchema } =
  await import('@/lib/aggregator-schema.server');

describe('resolveAggregatorSchemaPath', () => {
  const origNetwork = process.env.AGGREGATOR_NETWORK;
  const origBrand = process.env.AGGREGATOR_BRAND;

  afterEach(() => {
    if (origNetwork === undefined) delete process.env.AGGREGATOR_NETWORK;
    else process.env.AGGREGATOR_NETWORK = origNetwork;
    if (origBrand === undefined) delete process.env.AGGREGATOR_BRAND;
    else process.env.AGGREGATOR_BRAND = origBrand;
  });

  it('resolves the network-level schema for the default network', () => {
    delete process.env.AGGREGATOR_BRAND;
    const p = resolveAggregatorSchemaPath('registration.v1.json');
    // `config/blue_dot/schemas/aggregator` is a symlink to the shared
    // `config/schemas/aggregator`, so this is the same file the flat path
    // resolved to before override support existed.
    expect(p).toBe(
      path.resolve(
        process.cwd(),
        '../../config/blue_dot/schemas/aggregator',
        'registration.v1.json',
      ),
    );
  });

  it('prefers a brand override when the brand ships its own schema', () => {
    process.env.AGGREGATOR_NETWORK = 'blue_dot';
    process.env.AGGREGATOR_BRAND = 'up-gzb';
    const p = resolveAggregatorSchemaPath('registration.v1.json');
    expect(p).toBe(
      path.resolve(
        process.cwd(),
        '../../config/blue_dot/up-gzb/schemas/aggregator',
        'registration.v1.json',
      ),
    );
  });

  it('falls back to the shared default when the network has no schema dir', () => {
    process.env.AGGREGATOR_NETWORK = 'no_such_network';
    delete process.env.AGGREGATOR_BRAND;
    const p = resolveAggregatorSchemaPath('registration.v1.json');
    expect(p).toBe(
      path.resolve(process.cwd(), '../../config/schemas/aggregator', 'registration.v1.json'),
    );
  });
});

describe('patchTypeFromNetwork', () => {
  const origFetch = globalThis.fetch;

  beforeEach(() => {
    process.env.API_BASE_URL = 'http://api.internal:4000';
  });

  afterEach(() => {
    globalThis.fetch = origFetch;
    delete process.env.API_BASE_URL;
  });

  it('patches the type enum + ui:enumNames from the live network config', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          domains: [
            { id: 'seeker', label: 'Seekers' },
            { id: 'provider', label: 'Providers' },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const schema = { properties: { type: { enum: ['old'] } } } as never;
    const uiSchema: Record<string, unknown> = {};
    await patchTypeFromNetwork(schema, uiSchema);

    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.enum).toEqual(['seeker', 'provider']);
    expect(props.type!.oneOf).toEqual([
      { const: 'seeker', title: 'Seekers' },
      { const: 'provider', title: 'Providers' },
    ]);
    expect(uiSchema.type).toEqual({ 'ui:enumNames': ['Seekers', 'Providers'] });
  });

  it('patches the item choices and labels of a list field', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          domains: [
            { id: 'seeker', label: 'Seekers' },
            { id: 'provider', label: 'Providers' },
          ],
        }),
        { status: 200 },
      ),
    ) as unknown as typeof fetch;

    const schema = {
      properties: { type: { type: 'array', items: { type: 'string', enum: ['old'] } } },
    } as never;
    const uiSchema: Record<string, unknown> = { type: { 'ui:widget': 'checkboxes' } };
    await patchTypeFromNetwork(schema, uiSchema);

    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.items).toEqual({ type: 'string', enum: ['seeker', 'provider'] });
    expect(props.type!.enum).toBeUndefined();
    expect(uiSchema.type).toEqual({
      'ui:widget': 'checkboxes',
      items: { 'ui:enumNames': ['Seekers', 'Providers'] },
    });
  });

  it('falls back to the id when a domain has no label', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ domains: [{ id: 'tourist' }] }), { status: 200 }),
      ) as unknown as typeof fetch;
    const schema = { properties: { type: {} } } as never;
    const uiSchema: Record<string, unknown> = {};
    await patchTypeFromNetwork(schema, uiSchema);
    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.oneOf).toEqual([{ const: 'tourist', title: 'tourist' }]);
  });

  it('leaves the schema untouched when the response is not ok', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(new Response('nope', { status: 503 })) as unknown as typeof fetch;
    const schema = { properties: { type: { enum: ['seeker'] } } } as never;
    const uiSchema: Record<string, unknown> = {};
    await patchTypeFromNetwork(schema, uiSchema);
    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.enum).toEqual(['seeker']);
    expect(uiSchema.type).toBeUndefined();
  });

  it('leaves the schema untouched when domains is empty', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ domains: [] }), { status: 200 }),
      ) as unknown as typeof fetch;
    const schema = { properties: { type: { enum: ['seeker'] } } } as never;
    await patchTypeFromNetwork(schema, {});
    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.enum).toEqual(['seeker']);
  });

  it('falls back silently when the fetch throws', async () => {
    globalThis.fetch = vi
      .fn()
      .mockRejectedValue(new Error('ECONNREFUSED')) as unknown as typeof fetch;
    const schema = { properties: { type: { enum: ['seeker'] } } } as never;
    await expect(patchTypeFromNetwork(schema, {})).resolves.toBeUndefined();
    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.enum).toEqual(['seeker']);
  });

  it('no-ops when the schema has no `type` property', async () => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify({ domains: [{ id: 'seeker' }] }), { status: 200 }),
      ) as unknown as typeof fetch;
    const schema = { properties: {} } as never;
    await expect(patchTypeFromNetwork(schema, {})).resolves.toBeUndefined();
  });
  it.each([
    ['a domain with no id', { domains: [{ label: 'Seekers' }] }],
    ['a numeric id', { domains: [{ id: 7, label: 'Seekers' }] }],
    ['domains as an object', { domains: { seeker: 'Seekers' } }],
  ])('leaves the schema and UI schema untouched for %s', async (_label, body) => {
    globalThis.fetch = vi
      .fn()
      .mockResolvedValue(
        new Response(JSON.stringify(body), { status: 200 }),
      ) as unknown as typeof fetch;
    const schema = { properties: { type: { enum: ['seeker'] } } } as never;
    const uiSchema: Record<string, unknown> = {};
    await patchTypeFromNetwork(schema, uiSchema);
    const props = (schema as { properties: Record<string, Record<string, unknown>> }).properties;
    expect(props.type!.enum).toEqual(['seeker']);
    expect(uiSchema.type).toBeUndefined();
  });

  it('replaces a UI schema `type` entry that is not an object', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ domains: [{ id: 'seeker', label: 'Seekers' }] }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const schema = { properties: { type: {} } } as never;
    const uiSchema: Record<string, unknown> = { type: 'select' };
    await patchTypeFromNetwork(schema, uiSchema);
    expect(uiSchema.type).toEqual({ 'ui:enumNames': ['Seekers'] });
  });

  it('keeps the other keys of a UI schema `type` entry', async () => {
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ domains: [{ id: 'seeker', label: 'Seekers' }] }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const schema = { properties: { type: {} } } as never;
    const uiSchema: Record<string, unknown> = { type: { 'ui:widget': 'radio' } };
    await patchTypeFromNetwork(schema, uiSchema);
    expect(uiSchema.type).toEqual({ 'ui:widget': 'radio', 'ui:enumNames': ['Seekers'] });
  });
});

describe('loadRegistrationSchema', () => {
  const origFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = origFetch;
    readFileMock.mockReset();
  });

  it('translates the network domain options too, after patching them (signals-dpg#809)', async () => {
    getLocaleMock.mockResolvedValueOnce('hi');
    readFileMock.mockImplementation(async (file: string) => {
      if (file.endsWith(path.join('locales', 'hi.json'))) {
        return JSON.stringify({ text: { Seekers: 'नौकरी चाहने वाले' } });
      }
      return file.endsWith('.ui.json')
        ? JSON.stringify({ type: {} })
        : JSON.stringify({ type: 'object', properties: { type: { enum: ['old'] } } });
    });
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ domains: [{ id: 'seeker', label: 'Seekers' }] }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;
    const { schema, uiSchema } = await loadRegistrationSchema();
    expect(uiSchema['type']).toEqual({ 'ui:enumNames': ['नौकरी चाहने वाले'] });
    expect(schema.properties?.['type']).toMatchObject({
      enum: ['seeker'],
      oneOf: [{ const: 'seeker', title: 'नौकरी चाहने वाले' }],
    });
  });

  it('loads schema + uiSchema and patches the type enum', async () => {
    readFileMock
      .mockResolvedValueOnce(
        JSON.stringify({ type: 'object', properties: { type: { enum: ['old'] } } }),
      )
      .mockResolvedValueOnce(JSON.stringify({ type: {} }));
    globalThis.fetch = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ domains: [{ id: 'seeker', label: 'Seekers' }] }), {
        status: 200,
      }),
    ) as unknown as typeof fetch;

    const result = await loadRegistrationSchema();
    expect(result.schema.properties).toHaveProperty('type');
    expect(
      (result.schema.properties as Record<string, Record<string, unknown>>).type!.enum,
    ).toEqual(['seeker']);
    expect(result.uiSchema.type).toEqual({ 'ui:enumNames': ['Seekers'] });
  });
});
