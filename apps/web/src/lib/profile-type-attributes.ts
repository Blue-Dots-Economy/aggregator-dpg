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

/** One profile type with its item schemas, the default first. */
export interface ProfileType {
  domain: string;
  label: string;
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
const KNOWN_RULES: readonly string[] = [
  'min',
  'max',
  'min_length',
  'max_length',
  'pattern',
  'format',
  'unique',
];

/**
 * One rule as the table words it. `range` and `length_range` join a minimum
 * and a maximum into one phrase.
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
  const known = rules.filter((r) => KNOWN_RULES.includes(r.rule));
  const single = (name: string): RulePhrase[] =>
    known.filter((r) => r.rule === name).map((r) => ({ phrase: name, values: { value: r.value } }));
  return [
    ...pair(known, 'min', 'max', 'range'),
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
