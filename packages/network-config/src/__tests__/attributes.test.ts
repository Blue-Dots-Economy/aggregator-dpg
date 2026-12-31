// The flat attribute list built from a profile type's JSON Schema.

import { describe, it, expect } from 'vitest';
import { attributeConfig, schemaAttributes } from '../attributes.js';

const schema = {
  title: 'Seeker Profile',
  type: 'object',
  required: ['name', 'age'],
  'x-form-layout': {
    sections: [
      { title: 'Personal', fields: ['name', 'age', 'ghost'] },
      { title: 'Work', fields: ['experience', 'years', 'languages'] },
    ],
  },
  properties: {
    name: { type: 'string', title: 'Full Name', minLength: 1, private: true },
    age: { type: 'integer', title: 'Age', minimum: 14, maximum: 65 },
    experience: { type: 'string', title: 'Work Experience', enum: ['Fresher', 'Worked before'] },
    years: { type: 'string', 'x-show-if': { experience: ['Worked before'] } },
    languages: {
      type: 'array',
      title: 'Languages',
      description: 'Pick all',
      uniqueItems: true,
      items: { type: 'string', enum: ['English', 'Hindi'] },
    },
    cities: {
      type: 'array',
      minItems: 1,
      maxItems: 5,
      items: { type: 'string', minLength: 2 },
    },
    email: { type: 'string', format: 'email' },
    site: { type: 'string', 'x-uri': true },
    phone: { type: 'string', pattern: '^\\+[0-9]+$' },
    address: {
      type: 'object',
      required: ['city'],
      properties: { city: { type: 'string', title: 'City' }, pin: { type: 'string' } },
    },
    odd: { oneOf: [{ type: 'string' }] },
  },
};

function find(key: string) {
  const all = schemaAttributes(schema).sections.flatMap((s) => s.attributes);
  return all.find((a) => a.key === key);
}

describe('schemaAttributes', () => {
  it('groups by the form sections, then lists the rest with no title', () => {
    const result = schemaAttributes(schema);
    expect(result.title).toBe('Seeker Profile');
    expect(result.sections.map((s) => s.title)).toEqual(['Personal', 'Work', null]);
    expect(result.sections[0]?.attributes.map((a) => a.key)).toEqual(['name', 'age']);
    expect(result.sections[2]?.attributes.map((a) => a.key)).toEqual([
      'cities',
      'email',
      'site',
      'phone',
      'address',
      'address.city',
      'address.pin',
      'odd',
    ]);
    expect(result.attribute_count).toBe(13);
  });

  it('reads label, required, private and rules', () => {
    expect(find('name')).toMatchObject({
      label: 'Full Name',
      type: 'text',
      required: true,
      private: true,
      rules: [{ rule: 'min_length', value: '1' }],
    });
    expect(find('age')).toMatchObject({
      type: 'whole_number',
      rules: [
        { rule: 'min', value: '14' },
        { rule: 'max', value: '65' },
      ],
    });
    expect(find('phone')?.rules).toEqual([{ rule: 'pattern', value: '^\\+[0-9]+$' }]);
  });

  it('keeps the item count of a list apart from the length of each entry', () => {
    expect(find('cities')).toMatchObject({
      type: 'text',
      list: true,
      rules: [
        { rule: 'min_items', value: '1' },
        { rule: 'max_items', value: '5' },
        { rule: 'min_length', value: '2' },
      ],
    });
  });

  it('reads choices, lists and conditional attributes', () => {
    expect(find('experience')).toMatchObject({
      type: 'choice',
      list: false,
      allowed_values: ['Fresher', 'Worked before'],
    });
    expect(find('languages')).toMatchObject({
      type: 'choice',
      list: true,
      description: 'Pick all',
      allowed_values: ['English', 'Hindi'],
      rules: [{ rule: 'unique', value: 'true' }],
    });
    expect(find('years')).toMatchObject({ label: 'years', conditional: true });
    expect(find('experience')?.conditional).toBe(false);
  });

  it('names email and link types without repeating the format as a rule', () => {
    expect(find('email')).toMatchObject({ type: 'email', rules: [] });
    expect(find('site')?.type).toBe('link');
  });

  it('lists a nested object one level deep with dotted keys', () => {
    expect(find('address')?.type).toBe('group');
    expect(find('address.city')).toMatchObject({ label: 'City', required: true });
    expect(find('address.pin')?.required).toBe(false);
  });

  it('gives "other" for a property it does not recognise', () => {
    expect(find('odd')?.type).toBe('other');
  });

  it('handles a schema with no properties or layout', () => {
    expect(schemaAttributes({})).toEqual({ title: null, attribute_count: 0, sections: [] });
    expect(schemaAttributes({ properties: 'x', 'x-form-layout': 3 }).sections).toEqual([]);
    const flat = schemaAttributes({ properties: { a: { type: 'boolean' }, b: 7 } });
    expect(flat.sections).toEqual([
      { title: null, attributes: [expect.objectContaining({ key: 'a', type: 'yes_no' })] },
    ]);
  });
});

describe('attributeConfig', () => {
  it('reads the block with its required and optional attributes', () => {
    expect(
      attributeConfig({
        enabled: true,
        level: 'verification',
        bulk_upload_confirmation: 'mandatory',
        fields: { required: ['name', 'phone', 'name'], optional: ['email', 'phone'] },
      }),
    ).toEqual({
      configured: true,
      enabled: true,
      level: 'verification',
      bulk_upload_confirmation: 'mandatory',
      required: ['name', 'phone'],
      optional: ['email'],
    });
  });

  it('reads a block that is off and has no attributes', () => {
    expect(attributeConfig({ enabled: false })).toEqual({
      configured: true,
      enabled: false,
      level: null,
      bulk_upload_confirmation: null,
      required: [],
      optional: [],
    });
    expect(attributeConfig({ enabled: 'yes', fields: 'x' }).enabled).toBe(false);
  });

  it('reports a missing block as not configured', () => {
    expect(attributeConfig(undefined).configured).toBe(false);
    expect(attributeConfig('on').configured).toBe(false);
  });
});
