/**
 * Shapes and pure helpers for the attribute view of a profile type
 * (`apps/web`). No reads, so it is unit-tested directly.
 *
 * @module apps/web/src/lib/profile-type-attributes
 */

/** One check on an attribute's value, as the API sends it. */
export interface AttributeRule {
  rule: string;
  value: string;
}

/** One attribute of a profile type. */
export interface ProfileAttribute {
  key: string;
  label: string;
  description?: string | undefined;
  type: string;
  list: boolean;
  required: boolean;
  private: boolean;
  conditional: boolean;
  allowedValues: readonly string[];
  rules: readonly AttributeRule[];
}

/** A titled group of attributes; `title` is null for attributes outside every form section. */
export interface AttributeSection {
  title: string | null;
  attributes: readonly ProfileAttribute[];
}

/** The attributes of one item schema of a profile type. */
export interface ProfileItemType {
  itemType: string;
  title: string | null;
  isDefault: boolean;
  sections: readonly AttributeSection[];
}

/**
 * A profile type's verification or credential settings from the instance
 * config file: the attributes that take part and which of those are required.
 */
export interface AttributeConfig {
  /** False when the config file has no such block for the profile type. */
  configured: boolean;
  enabled: boolean;
  level: string | null;
  bulkUploadConfirmation: string | null;
  required: readonly string[];
  optional: readonly string[];
}

/** One profile type with its item schemas, the default first, and its settings. */
export interface ProfileType {
  domain: string;
  label: string;
  verification: AttributeConfig;
  itemTypes: readonly ProfileItemType[];
}

/** Query parameter that names the profile type. */
export const PROFILE_TYPE_PARAM = 'type';

/** How many allowed values a row shows before the rest go behind "+N more". */
export const ALLOWED_VALUES_SHOWN = 4;

/** The attribute types the console has a name for; any other shows as "other". */
export const KNOWN_ATTRIBUTE_TYPES: readonly string[] = [
  'text',
  'number',
  'whole_number',
  'yes_no',
  'choice',
  'date',
  'email',
  'link',
  'group',
];

/** The rules the console has wording for; any other is left out. */
const KNOWN_RULES: ReadonlySet<string> = new Set([
  'min',
  'max',
  'min_length',
  'max_length',
  'min_items',
  'max_items',
  'pattern',
  'format',
  'unique',
]);

/**
 * One rule as the table words it. `range`, `length_range` and `items_range`
 * join a minimum and a maximum into one phrase.
 */
export interface RulePhrase {
  phrase: string;
  values: Record<string, string>;
}

/** Joins a `low` / `high` pair into one phrase when both are set. */
function pair(
  rules: readonly AttributeRule[],
  low: string,
  high: string,
  joined: string,
): RulePhrase[] {
  const min = rules.find((r) => r.rule === low)?.value;
  const max = rules.find((r) => r.rule === high)?.value;
  if (min !== undefined && max !== undefined) return [{ phrase: joined, values: { min, max } }];
  if (min !== undefined) return [{ phrase: low, values: { value: min } }];
  if (max !== undefined) return [{ phrase: high, values: { value: max } }];
  return [];
}

/**
 * Turns an attribute's rules into the phrases the table shows.
 *
 * @param rules - The attribute's rules.
 * @returns The phrases, in a fixed order; a rule with no wording is left out.
 */
export function rulePhrases(rules: readonly AttributeRule[]): RulePhrase[] {
  const known = rules.filter((r) => KNOWN_RULES.has(r.rule));
  const single = (name: string): RulePhrase[] =>
    known.filter((r) => r.rule === name).map((r) => ({ phrase: name, values: { value: r.value } }));
  return [
    ...pair(known, 'min', 'max', 'range'),
    ...pair(known, 'min_items', 'max_items', 'items_range'),
    ...pair(known, 'min_length', 'max_length', 'length_range'),
    ...single('format'),
    ...single('pattern'),
    ...single('unique'),
  ];
}

/** Counts shown in the summary line of an item type. */
export interface AttributeCounts {
  total: number;
  required: number;
  private: number;
}

/**
 * Counts the attributes of an item type.
 *
 * @param itemType - The item type.
 * @returns How many attributes it has, and how many are required and private.
 */
export function attributeCounts(itemType: ProfileItemType): AttributeCounts {
  const all = itemType.sections.flatMap((section) => section.attributes);
  return {
    total: all.length,
    required: all.filter((a) => a.required).length,
    private: all.filter((a) => a.private).length,
  };
}

/**
 * Picks the entry a `?type=` or `?item=` value names.
 *
 * @param entries - The choices, in display order.
 * @param keyOf - The key of one choice.
 * @param wanted - The value from the URL.
 * @returns The named entry, else the first; undefined when there are none.
 */
export function pick<T>(
  entries: readonly T[],
  keyOf: (entry: T) => string,
  wanted: string | undefined,
): T | undefined {
  return entries.find((entry) => keyOf(entry) === wanted) ?? entries[0];
}

/** An attribute's part in a verification or credential config. */
export type ConfigRole = 'required' | 'optional' | 'none';

/**
 * Says what part an attribute has in a config.
 *
 * @param config - The profile type's settings.
 * @param key - The attribute key.
 * @returns `required`, `optional` (in the config, not required) or `none`.
 */
export function configRole(config: AttributeConfig, key: string): ConfigRole {
  if (config.required.includes(key)) return 'required';
  return config.optional.includes(key) ? 'optional' : 'none';
}

/** The verification level at which a profile also gets a credential. */
export const CREDENTIAL_LEVEL = 'vc';

/** The settings shown for a profile type with nothing set up. */
const NOT_CONFIGURED: AttributeConfig = {
  configured: false,
  enabled: false,
  level: null,
  bulkUploadConfirmation: null,
  required: [],
  optional: [],
};

/**
 * The settings a config tab shows for a profile type.
 *
 * Credentials are a level of verification, so the credential tab shows the
 * verification settings when their level is the credential level.
 *
 * @param profileType - The profile type.
 * @param kind - `verification`, or `vc` for the credential tab.
 * @returns The settings, with `configured: false` when the tab has none.
 */
export function configFor(profileType: ProfileType, kind: 'verification' | 'vc'): AttributeConfig {
  const config = profileType.verification;
  if (kind === 'verification') return config;
  return config.configured && config.level === CREDENTIAL_LEVEL ? config : NOT_CONFIGURED;
}

/** How a config's attributes match an item type's schema. */
export interface ConfigCoverage {
  /** Attributes of the schema. */
  total: number;
  /** Schema attributes the config names. */
  included: number;
  /** Schema attributes the config requires. */
  required: number;
  /** Keys the config names that the schema does not have. */
  unknown: string[];
}

/**
 * Matches a config against an item type's attributes.
 *
 * @param config - The profile type's settings.
 * @param itemType - The item type whose attributes are shown.
 * @returns The counts, and the config keys missing from the schema.
 */
export function configCoverage(config: AttributeConfig, itemType: ProfileItemType): ConfigCoverage {
  const keys = itemType.sections.flatMap((section) => section.attributes.map((a) => a.key));
  const named = [...config.required, ...config.optional];
  return {
    total: keys.length,
    included: keys.filter((key) => named.includes(key)).length,
    required: keys.filter((key) => config.required.includes(key)).length,
    unknown: named.filter((key) => !keys.includes(key)),
  };
}

/**
 * Keeps only the attributes a test accepts.
 *
 * @param itemType - The item type.
 * @param keep - Says whether an attribute stays.
 * @returns The item type with the kept attributes; a section left empty is dropped.
 */
export function onlyAttributes(
  itemType: ProfileItemType,
  keep: (attribute: ProfileAttribute) => boolean,
): ProfileItemType {
  return {
    ...itemType,
    sections: itemType.sections
      .map((section) => ({ ...section, attributes: section.attributes.filter(keep) }))
      .filter((section) => section.attributes.length > 0),
  };
}
