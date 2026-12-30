// The attribute view's helpers and its read of GET /v1/instance/profile-types.

import { describe, it, expect, vi } from 'vitest';
import type { z } from 'zod';

const body = vi.hoisted(() => ({ value: undefined as unknown }));

vi.mock('@/lib/console-actor', () => ({
  getConsoleActor: vi.fn(async () => ({ ok: true, me: { kind: 'admin', is_network_admin: true } })),
}));
// Parses the stubbed body with the schema the caller passes, as the real read does.
vi.mock('@/lib/console-api.server', () => ({
  consoleReadOptional: vi.fn(async (_path: string, schema: z.ZodType) => {
    const parsed = schema.safeParse(body.value);
    return parsed.success ? parsed.data : null;
  }),
}));

import {
  attributeCounts,
  configCoverage,
  configFor,
  configRole,
  onlyAttributes,
  pick,
  rulePhrases,
} from '@/lib/profile-type-attributes';
import { readProfileTypes } from '@/lib/profile-type-attributes.server';

describe('rulePhrases', () => {
  it('joins a minimum and a maximum into one range', () => {
    expect(
      rulePhrases([
        { rule: 'min', value: '14' },
        { rule: 'max', value: '65' },
      ]),
    ).toEqual([{ phrase: 'range', values: { min: '14', max: '65' } }]);
  });

  it('keeps a lone bound, and words length, format, pattern and unique', () => {
    expect(
      rulePhrases([
        { rule: 'unique', value: 'true' },
        { rule: 'pattern', value: '^a$' },
        { rule: 'min_length', value: '1' },
        { rule: 'max', value: '9' },
        { rule: 'format', value: 'time' },
      ]).map((p) => p.phrase),
    ).toEqual(['max', 'min_length', 'format', 'pattern', 'unique']);
  });

  it('words the entry count of a list apart from the length of each entry', () => {
    expect(
      rulePhrases([
        { rule: 'min_items', value: '1' },
        { rule: 'max_items', value: '5' },
        { rule: 'min_length', value: '2' },
      ]),
    ).toEqual([
      { phrase: 'items_range', values: { min: '1', max: '5' } },
      { phrase: 'min_length', values: { value: '2' } },
    ]);
    expect(rulePhrases([{ rule: 'min_items', value: '1' }])).toEqual([
      { phrase: 'min_items', values: { value: '1' } },
    ]);
  });

  it('leaves out a rule it has no wording for', () => {
    expect(rulePhrases([{ rule: 'multiple_of', value: '5' }])).toEqual([]);
  });
});

describe('pick', () => {
  const entries = [{ id: 'seeker' }, { id: 'provider' }];
  it('returns the named entry, else the first', () => {
    expect(pick(entries, (e) => e.id, 'provider')?.id).toBe('provider');
    expect(pick(entries, (e) => e.id, 'zzz')?.id).toBe('seeker');
    expect(pick(entries, (e) => e.id, undefined)?.id).toBe('seeker');
    expect(pick([], (e: { id: string }) => e.id, 'seeker')).toBeUndefined();
  });
});

describe('readProfileTypes', () => {
  it('maps a full body and counts its attributes', async () => {
    body.value = {
      profile_types: [
        {
          domain: 'seeker',
          plural_label: 'Seekers',
          item_types: [
            {
              item_type: 'profile_1.0',
              title: 'Seeker Profile',
              default: true,
              sections: [
                {
                  title: 'Personal',
                  attributes: [
                    {
                      key: 'name',
                      label: 'Full Name',
                      type: 'text',
                      list: false,
                      required: true,
                      private: true,
                      conditional: false,
                      rules: [{ rule: 'min_length', value: '1' }],
                    },
                    { key: 'gender', type: 'choice', allowed_values: ['Male', 'Female'] },
                  ],
                },
              ],
            },
          ],
        },
      ],
    };
    const types = await readProfileTypes();
    const itemType = types?.[0]?.itemTypes[0];
    expect(types?.[0]?.label).toBe('Seekers');
    expect(itemType && attributeCounts(itemType)).toEqual({ total: 2, required: 1, private: 1 });
    expect(itemType?.sections[0]?.attributes[1]).toMatchObject({
      key: 'gender',
      label: 'gender',
      required: false,
      allowedValues: ['Male', 'Female'],
      rules: [],
    });
  });

  it('reads the verification and VC config and matches them to the attributes', async () => {
    body.value = {
      profile_types: [
        {
          domain: 'seeker',
          verification: {
            configured: true,
            enabled: true,
            level: 'verification',
            bulk_upload_confirmation: 'mandatory',
            required: ['name'],
            optional: ['age', 'ghost'],
          },
          item_types: [
            {
              item_type: 'profile_1.0',
              sections: [{ attributes: [{ key: 'name' }, { key: 'age' }, { key: 'gender' }] }],
            },
          ],
        },
      ],
    };
    const type = (await readProfileTypes())?.[0];
    const itemType = type?.itemTypes[0];
    if (!type || !itemType) throw new Error('no profile type');
    expect(type.verification).toMatchObject({
      configured: true,
      enabled: true,
      level: 'verification',
    });
    expect(configRole(type.verification, 'name')).toBe('required');
    expect(configRole(type.verification, 'age')).toBe('optional');
    expect(configRole(type.verification, 'gender')).toBe('none');
    expect(configCoverage(type.verification, itemType)).toEqual({
      total: 3,
      included: 2,
      required: 1,
      unknown: ['ghost'],
    });
    const shown = onlyAttributes(itemType, (x) => configRole(type.verification, x.key) !== 'none');
    expect(shown.sections.flatMap((x) => x.attributes.map((y) => y.key))).toEqual(['name', 'age']);
    expect(onlyAttributes(itemType, () => false).sections).toEqual([]);
    // Credentials are a level of verification: this profile type is at the verification level.
    expect(configFor(type, 'verification')).toBe(type.verification);
    expect(configFor(type, 'vc')).toEqual({
      configured: false,
      enabled: false,
      level: null,
      bulkUploadConfirmation: null,
      required: [],
      optional: [],
    });
    const credentialed = { ...type, verification: { ...type.verification, level: 'vc' } };
    expect(configFor(credentialed, 'vc')).toBe(credentialed.verification);
  });

  it('drops malformed entries and keeps the rest', async () => {
    body.value = {
      profile_types: [
        7,
        { plural_label: 'No domain' },
        {
          domain: 'provider',
          item_types: [
            {
              item_type: 'job_1.0',
              sections: [{ attributes: [{ label: 'no key' }, { key: 'role', rules: 'x' }] }],
            },
            { title: 'no item type' },
          ],
        },
      ],
    };
    const types = await readProfileTypes();
    expect(types).toHaveLength(1);
    expect(types?.[0]).toMatchObject({ domain: 'provider', label: 'provider' });
    expect(types?.[0]?.itemTypes).toHaveLength(1);
    expect(types?.[0]?.itemTypes[0]?.sections[0]?.attributes).toEqual([
      expect.objectContaining({ key: 'role', type: 'other', rules: [], allowedValues: [] }),
    ]);
  });

  it('gives null when the read failed and an empty list for an empty body', async () => {
    body.value = 'nope';
    expect(await readProfileTypes()).toBeNull();
    body.value = {};
    expect(await readProfileTypes()).toEqual([]);
  });
});
