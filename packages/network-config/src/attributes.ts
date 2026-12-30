/**
 * Turns a profile type's JSON Schema into a flat list of attributes, grouped
 * by the schema's form sections (`@aggregator-dpg/network-config`).
 *
 * The console shows this list, and settings that name an attribute are checked
 * against it. An unknown keyword is ignored and never fails the conversion.
 *
 * @module @aggregator-dpg/network-config/attributes
 */

import { z } from 'zod';

/** What kind of value an attribute holds. */
export const ATTRIBUTE_TYPES = [
  'text',
  'number',
  'whole_number',
  'yes_no',
  'choice',
  'date',
  'email',
  'link',
  'group',
  'other',
] as const;

/**
 * The checks a schema can put on an attribute's value.
 *
 * `min_items` and `max_items` count the entries of a list. On a list, every
 * other rule applies to each entry.
 */
export const ATTRIBUTE_RULES = [
  'min',
  'max',
  'min_length',
  'max_length',
  'min_items',
  'max_items',
  'pattern',
  'format',
  'unique',
] as const;

/** One check on an attribute's value. `value` is text so every rule has one shape. */
export const AttributeRuleSchema = z.object({
  rule: z.enum(ATTRIBUTE_RULES),
  value: z.string(),
});
export type AttributeRule = z.infer<typeof AttributeRuleSchema>;

/** One attribute of a profile type. */
export const ProfileAttributeSchema = z.object({
  key: z.string(),
  label: z.string(),
  description: z.string().optional(),
  type: z.enum(ATTRIBUTE_TYPES),
  list: z.boolean(),
  required: z.boolean(),
  private: z.boolean(),
  conditional: z.boolean(),
  allowed_values: z.array(z.string()).optional(),
  rules: z.array(AttributeRuleSchema),
});
export type ProfileAttribute = z.infer<typeof ProfileAttributeSchema>;

/** A titled group of attributes. `title` is null for attributes outside every form section. */
export const AttributeSectionSchema = z.object({
  title: z.string().nullable(),
  attributes: z.array(ProfileAttributeSchema),
});
export type AttributeSection = z.infer<typeof AttributeSectionSchema>;

/** The attributes of one item schema. */
export const SchemaAttributesSchema = z.object({
  title: z.string().nullable(),
  attribute_count: z.number().int(),
  sections: z.array(AttributeSectionSchema),
});
export type SchemaAttributes = z.infer<typeof SchemaAttributesSchema>;

type Json = Record<string, unknown>;

/** Schema keyword that holds the form sections. */
const FORM_LAYOUT_KEY = 'x-form-layout';
/** Schema keyword that shows an attribute only for some answers. */
const SHOW_IF_KEY = 'x-show-if';
/** Schema keyword that marks a text attribute as a web address. */
const URI_MARKER_KEY = 'x-uri';

/** Numeric, length and item-count keywords, with the rule each becomes. */
const VALUE_RULES: readonly (readonly [string, AttributeRule['rule']])[] = [
  ['minimum', 'min'],
  ['maximum', 'max'],
  ['minLength', 'min_length'],
  ['maxLength', 'max_length'],
  ['minItems', 'min_items'],
  ['maxItems', 'max_items'],
];

function isObject(value: unknown): value is Json {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function textOf(value: unknown): string | undefined {
  return typeof value === 'string' && value !== '' ? value : undefined;
}

/** The strings in a list; anything else is left out. */
function stringsOf(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry) =>
    typeof entry === 'string' || typeof entry === 'number' ? [String(entry)] : [],
  );
}

/** The type named by a property's own keywords, before list handling. */
function typeOf(property: Json): ProfileAttribute['type'] {
  if (Array.isArray(property.enum)) return 'choice';
  switch (property.type) {
    case 'string': {
      if (property.format === 'email') return 'email';
      if (property.format === 'date' || property.format === 'date-time') return 'date';
      if (property.format === 'uri' || property[URI_MARKER_KEY] === true) return 'link';
      return 'text';
    }
    case 'integer':
      return 'whole_number';
    case 'number':
      return 'number';
    case 'boolean':
      return 'yes_no';
    case 'object':
      return 'group';
    default:
      return 'other';
  }
}

function rulesOf(property: Json, type: ProfileAttribute['type']): AttributeRule[] {
  const rules: AttributeRule[] = [];
  for (const [keyword, rule] of VALUE_RULES) {
    const value = property[keyword];
    if (typeof value === 'number') rules.push({ rule, value: String(value) });
  }
  const pattern = textOf(property.pattern);
  if (pattern) rules.push({ rule: 'pattern', value: pattern });
  const format = textOf(property.format);
  // A format that already decided the type is not repeated as a rule.
  if (format && type === 'text') rules.push({ rule: 'format', value: format });
  if (property.uniqueItems === true) rules.push({ rule: 'unique', value: 'true' });
  return rules;
}

/** Builds one attribute from a schema property. */
function attributeOf(key: string, property: Json, required: ReadonlySet<string>): ProfileAttribute {
  const items = isObject(property.items) ? property.items : undefined;
  const list = property.type === 'array';
  // A list takes its type and allowed values from its items.
  const source = list && items ? items : property;
  const type = list && !items ? 'other' : typeOf(source);
  const allowed = stringsOf(source.enum);
  const description = textOf(property.description);
  return {
    key,
    label: textOf(property.title) ?? key,
    ...(description ? { description } : {}),
    type,
    list,
    required: required.has(key),
    private: property.private === true,
    conditional: isObject(property[SHOW_IF_KEY]),
    ...(allowed.length > 0 ? { allowed_values: allowed } : {}),
    rules: [...rulesOf(property, type), ...(list && items ? rulesOf(items, type) : [])],
  };
}

/**
 * The attributes of one property: itself, then the properties of a nested
 * object with a dotted key, one level deep.
 */
function attributesOf(
  key: string,
  property: Json,
  required: ReadonlySet<string>,
): ProfileAttribute[] {
  const own = attributeOf(key, property, required);
  if (own.type !== 'group' || own.list || !isObject(property.properties)) return [own];
  const nestedRequired = new Set(stringsOf(property.required).map((name) => `${key}.${name}`));
  const nested = Object.entries(property.properties).flatMap(([name, child]) =>
    isObject(child) ? [attributeOf(`${key}.${name}`, child, nestedRequired)] : [],
  );
  return [own, ...nested];
}

/** The form sections of a schema as `{ title, fields }`; malformed entries are left out. */
function layoutSections(schema: Json): { title: string | null; fields: string[] }[] {
  const layout = schema[FORM_LAYOUT_KEY];
  if (!isObject(layout) || !Array.isArray(layout.sections)) return [];
  return layout.sections.flatMap((section) =>
    isObject(section)
      ? [{ title: textOf(section.title) ?? null, fields: stringsOf(section.fields) }]
      : [],
  );
}

/**
 * Lists the attributes of a profile type's JSON Schema.
 *
 * Sections follow the schema's form layout. Attributes in no section come
 * last, in schema order, in a section with no title. A section that names a
 * field the schema does not have skips it.
 *
 * @param schema - The item schema from `network.json`.
 * @returns The schema's title, its attributes by section, and their count.
 */
export function schemaAttributes(schema: Record<string, unknown>): SchemaAttributes {
  const properties = isObject(schema.properties) ? schema.properties : {};
  const required = new Set(stringsOf(schema.required));
  const placed = new Set<string>();
  const sections: AttributeSection[] = [];

  for (const section of layoutSections(schema)) {
    const attributes = section.fields.flatMap((key) => {
      const property = properties[key];
      if (!isObject(property) || placed.has(key)) return [];
      placed.add(key);
      return attributesOf(key, property, required);
    });
    if (attributes.length > 0) sections.push({ title: section.title, attributes });
  }

  const rest = Object.entries(properties).flatMap(([key, property]) =>
    isObject(property) && !placed.has(key) ? attributesOf(key, property, required) : [],
  );
  if (rest.length > 0) sections.push({ title: null, attributes: rest });

  return {
    title: textOf(schema.title) ?? null,
    attribute_count: sections.reduce((count, section) => count + section.attributes.length, 0),
    sections,
  };
}

/**
 * A profile type's verification or credential settings from `config.json`:
 * which attributes take part and which of those are required.
 *
 * `configured` is false when `config.json` has no such block for the profile type.
 */
export const AttributeConfigSchema = z.object({
  configured: z.boolean(),
  enabled: z.boolean(),
  level: z.string().nullable(),
  bulk_upload_confirmation: z.string().nullable(),
  required: z.array(z.string()),
  optional: z.array(z.string()),
});
export type AttributeConfig = z.infer<typeof AttributeConfigSchema>;

/**
 * Reads one `verification`-shaped block of a domain in `config.json`.
 *
 * The block is `{ enabled, level, bulk_upload_confirmation, fields: { required, optional } }`.
 * A missing or malformed part reads as not set; an attribute listed in both
 * lists counts as required.
 *
 * @param block - The block as loaded, or undefined when the domain has none.
 * @returns The settings, with `configured: false` when there is no block.
 */
export function attributeConfig(block: unknown): AttributeConfig {
  if (!isObject(block)) {
    return {
      configured: false,
      enabled: false,
      level: null,
      bulk_upload_confirmation: null,
      required: [],
      optional: [],
    };
  }
  const fields = isObject(block.fields) ? block.fields : {};
  const required = [...new Set(stringsOf(fields.required))];
  return {
    configured: true,
    enabled: block.enabled === true,
    level: textOf(block.level) ?? null,
    bulk_upload_confirmation: textOf(block.bulk_upload_confirmation) ?? null,
    required,
    optional: [...new Set(stringsOf(fields.optional))].filter((key) => !required.includes(key)),
  };
}
