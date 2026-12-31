/**
 * Network labels (signals-dpg#809): the text a network's configuration shows
 * users, in each language the network offers (`@aggregator-dpg/network-config`).
 *
 * Translations live in `locales/<lang>.json` beside `network.json`, keyed the
 * same way as Signals' labels (`packages/schemas/src/network_labels.ts` in
 * signals-dpg) so one file serves both apps. English is built from
 * `network.json` itself, so it can never drift; each translation is laid over
 * it, and stored values (enum values) never change.
 *
 * @module @aggregator-dpg/network-config/labels
 */

import { z } from 'zod';
import { LOCALE_CODE_PATTERN } from '@aggregator-dpg/shared-primitives/locale';
import type { ConsentLocaleText, LabelTree } from './interface.js';

export type { LabelTree };

/** ISO 639 language code, lower case: `en`, `hi`, `kok`. */
export const LocaleCodeSchema = z
  .string()
  .regex(LOCALE_CODE_PATTERN, 'expected a lower-case ISO 639 language code');

/** `network.json` `languages` block: the default language and every language it offers. */
export const NetworkLanguagesSchema = z
  .object({
    default: LocaleCodeSchema,
    supported: z.array(LocaleCodeSchema).min(1),
  })
  .refine((l) => l.supported.includes(l.default), {
    message: 'languages.default must be one of languages.supported',
    path: ['default'],
  });
/** A parsed `languages` block. */
export type NetworkLanguages = z.infer<typeof NetworkLanguagesSchema>;

/** Validates a {@link LabelTree}. */
export const LabelTreeSchema: z.ZodType<LabelTree> = z.lazy(() =>
  z.record(z.string(), z.union([z.string(), LabelTreeSchema])),
);

/** A `locales/<lang>.json` file. `_review.pending` lists machine-drafted paths awaiting review. */
export const NetworkLocaleFileSchema = z
  .object({ _review: z.object({ pending: z.array(z.string()) }).optional() })
  .catchall(LabelTreeSchema);
/** A parsed `locales/<lang>.json` file. */
export type NetworkLocaleFile = z.infer<typeof NetworkLocaleFileSchema>;

type JsonObject = Record<string, unknown>;
const isObject = (v: unknown): v is JsonObject =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
/** Shape check only: values are validated when the locale file is parsed. */
const isTree = (v: unknown): v is LabelTree => isObject(v);

/**
 * Returns a locale file's labels without `_review`, which is for reviewers only.
 *
 * @param file - A validated locale file.
 * @returns The label tree to lay over English.
 */
export function localeFileLabels(file: NetworkLocaleFile): LabelTree {
  const labels: LabelTree = {};
  for (const [key, value] of Object.entries(file)) {
    if (key !== '_review' && (typeof value === 'string' || isTree(value))) labels[key] = value;
  }
  return labels;
}

function put(target: LabelTree, key: string, value: unknown): void {
  if (typeof value === 'string' && value.trim() !== '') target[key] = value;
}

function putTree(target: LabelTree, key: string, value: LabelTree): void {
  if (Object.keys(value).length > 0) target[key] = value;
}

/**
 * Returns the labels of one JSON schema: title, description, section titles
 * and every property, recursively.
 *
 * @param schema - A JSON schema from `network.json`.
 * @returns Its English labels.
 */
export function schemaLabels(schema: unknown): LabelTree {
  const out: LabelTree = {};
  if (!isObject(schema)) return out;
  put(out, 'title', schema['title']);
  put(out, 'description', schema['description']);

  const layout = schema['x-form-layout'];
  if (isObject(layout) && Array.isArray(layout['sections'])) {
    const sections: LabelTree = {};
    for (const section of layout['sections']) {
      if (isObject(section)) put(sections, String(section['title']), section['title']);
    }
    putTree(out, 'sections', sections);
  }

  if (isObject(schema['properties'])) {
    const properties: LabelTree = {};
    for (const [name, property] of Object.entries(schema['properties'])) {
      putTree(properties, name, propertyLabels(property));
    }
    putTree(out, 'properties', properties);
  }
  return out;
}

function propertyLabels(property: unknown): LabelTree {
  const out: LabelTree = {};
  if (!isObject(property)) return out;
  put(out, 'title', property['title']);
  put(out, 'description', property['description']);
  put(out, 'placeholder', property['placeholder']);
  put(out, 'x-error-message', property['x-error-message']);
  putTree(out, 'enum', enumLabels(property));
  if (isObject(property['items'])) putTree(out, 'items', propertyLabels(property['items']));
  if (isObject(property['properties'])) {
    const nested = schemaLabels({ properties: property['properties'] })['properties'];
    if (isTree(nested)) putTree(out, 'properties', nested);
  }
  return out;
}

/**
 * Option label per stored value: the matching `enumNames` entry, else the
 * value. `enumNames` counts only when it names every option.
 */
function enumLabels(property: JsonObject): LabelTree {
  const out: LabelTree = {};
  const values = property['enum'];
  if (!Array.isArray(values)) return out;
  const enumNames: unknown = property['enumNames'];
  const names: unknown[] =
    Array.isArray(enumNames) && enumNames.length === values.length ? enumNames : [];
  values.forEach((value, i) => {
    if (typeof value !== 'string') return;
    const name = names[i];
    put(out, value, typeof name === 'string' ? name : value);
  });
  return out;
}

function domainLabels(domain: JsonObject): LabelTree {
  const labels: LabelTree = {};
  put(labels, 'description', domain['description']);
  put(labels, 'label', domain['label']);
  put(labels, 'my_items_label', domain['my_items_label']);
  const prompt = domain['profile_completion_prompt'];
  if (isObject(prompt)) {
    const texts: LabelTree = {};
    put(texts, 'heading', prompt['heading']);
    put(texts, 'body', prompt['body']);
    putTree(labels, 'profile_completion_prompt', texts);
  }
  return labels;
}

function actionLabels(action: JsonObject): LabelTree {
  const labels: LabelTree = {};
  put(labels, 'description', action['description']);
  const interactions: LabelTree = {};
  const list = Array.isArray(action['interactions']) ? action['interactions'] : [];
  for (const interaction of list) {
    if (!isObject(interaction)) continue;
    const forms: LabelTree = {};
    putTree(forms, 'requirement_schema', schemaLabels(interaction['requirement_schema']));
    putTree(forms, 'event_schema', schemaLabels(interaction['event_schema']));
    const from = String(interaction['from_domain']);
    const to = String(interaction['to_domain']);
    putTree(interactions, `${from}->${to}`, forms);
  }
  putTree(labels, 'interactions', interactions);
  return labels;
}

/**
 * Builds a network's English labels from its `network.json`.
 *
 * @param network - The parsed `network.json`.
 * @returns English labels: `network`, `domains`, `schemas` (`<domain>/<item_type>`) and `actions`.
 */
export function buildEnglishLabels(network: unknown): LabelTree {
  const out: LabelTree = {};
  if (!isObject(network)) return out;

  const meta: LabelTree = {};
  put(meta, 'display_name', network['display_name']);
  put(meta, 'description', network['description']);
  putTree(out, 'network', meta);

  const domains: LabelTree = {};
  const schemas: LabelTree = {};
  for (const domain of Array.isArray(network['domains']) ? network['domains'] : []) {
    if (!isObject(domain) || typeof domain['id'] !== 'string') continue;
    putTree(domains, domain['id'], domainLabels(domain));
    const itemSchemas = isObject(domain['item_schemas']) ? domain['item_schemas'] : {};
    for (const [itemType, schema] of Object.entries(itemSchemas)) {
      putTree(schemas, `${domain['id']}/${itemType}`, schemaLabels(schema));
    }
  }
  putTree(out, 'domains', domains);
  putTree(out, 'schemas', schemas);

  const actions: LabelTree = {};
  const actionMap = isObject(network['actions']) ? network['actions'] : {};
  for (const [actionId, action] of Object.entries(actionMap)) {
    if (isObject(action)) putTree(actions, actionId, actionLabels(action));
  }
  putTree(out, 'actions', actions);
  return out;
}

/**
 * Lays a translation over English labels.
 *
 * A translation wins where it has a non-empty string; the result keeps
 * `base`'s shape, so a key for a field since removed from `network.json` is
 * dropped and a missing translation shows English.
 *
 * @param base - English labels.
 * @param over - Translated labels.
 * @returns The merged labels.
 */
export function mergeLabels(base: LabelTree, over: LabelTree): LabelTree {
  const out: LabelTree = { ...base };
  for (const [key, current] of Object.entries(base)) {
    const value = over[key];
    if (typeof current === 'string') {
      if (typeof value === 'string' && value.trim() !== '') out[key] = value;
    } else if (isTree(value)) {
      out[key] = mergeLabels(current, value);
    }
  }
  return out;
}

/**
 * Picks the label language for a request.
 *
 * Takes the first `Accept-Language` tag whose language (`hi` in `hi-IN`) has
 * labels, honouring `q` weights; else `fallback`.
 *
 * @param acceptLanguage - The `Accept-Language` header, if any.
 * @param available - Languages that have labels.
 * @param fallback - Language to use when none matches; the network's own language.
 * @returns The language to use.
 */
export function pickLabelLocale(
  acceptLanguage: string | undefined,
  available: readonly string[],
  fallback = 'en',
): string {
  const tags = (acceptLanguage ?? '')
    .split(',')
    .map((part, index) => {
      const [tag = '', ...params] = part.trim().split(';');
      const q = params.map((p) => p.trim()).find((p) => p.startsWith('q='));
      const weight = q ? Number(q.slice(2)) : 1;
      return { lang: tag.trim().toLowerCase().split('-')[0] ?? '', weight, index };
    })
    .filter((t) => t.lang !== '' && Number.isFinite(t.weight) && t.weight > 0)
    .sort((a, b) => b.weight - a.weight || a.index - b.index);
  return tags.find((t) => available.includes(t.lang))?.lang ?? fallback;
}

/**
 * Returns one schema's labels in a language.
 *
 * @param labels - Labels per language, as the loader builds them.
 * @param locale - The language.
 * @param schemaKey - `<domain>/<item_type>`.
 * @returns The schema's labels, or undefined when there are none.
 */
export function schemaLabelsFor(
  labels: Record<string, LabelTree> | undefined,
  locale: string,
  schemaKey: string,
): LabelTree | undefined {
  const schemas = labels?.[locale]?.['schemas'];
  const found = isTree(schemas) ? schemas[schemaKey] : undefined;
  return isTree(found) ? found : undefined;
}

/** A schema with its text replaced, and its option labels per field. */
export interface LocalisedSchema<T> {
  /** Copy of the schema with titles, descriptions, placeholders, error messages and section titles replaced. */
  schema: T;
  /**
   * Option label per stored value, per top-level field. For a list field the
   * labels belong to its items. Stored values are unchanged.
   */
  enumLabels: Record<string, Record<string, string>>;
}

const TEXT_KEYS = ['title', 'description', 'placeholder', 'x-error-message'] as const;

function applyPropertyText(property: JsonObject, labels: LabelTree): void {
  for (const key of TEXT_KEYS) {
    const text = labels[key];
    if (typeof text === 'string' && typeof property[key] === 'string') property[key] = text;
  }
  const items = labels['items'];
  if (isObject(property['items']) && isTree(items)) applyPropertyText(property['items'], items);
  const nested = labels['properties'];
  if (isObject(property['properties']) && isTree(nested)) {
    for (const [name, child] of Object.entries(property['properties'])) {
      const childLabels = nested[name];
      if (isObject(child) && isTree(childLabels)) applyPropertyText(child, childLabels);
    }
  }
}

function stringMap(tree: unknown): Record<string, string> | null {
  if (!isObject(tree)) return null;
  const out: Record<string, string> = {};
  for (const [value, label] of Object.entries(tree)) {
    if (typeof label === 'string') out[value] = label;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * Applies one schema's labels to a copy of it.
 *
 * @param schema - The JSON schema to show.
 * @param labels - Its labels in the chosen language (`schemas.<domain>/<item_type>`); anything that is not a label tree is ignored.
 * @returns The schema copy with translated text, and the option labels per field.
 */
export function localiseSchema<T extends object>(schema: T, labels: unknown): LocalisedSchema<T> {
  const result = structuredClone(schema);
  const enumLabelsOut: Record<string, Record<string, string>> = {};
  const copy: unknown = result;
  if (!isTree(labels) || !isObject(copy)) return { schema: result, enumLabels: enumLabelsOut };

  for (const key of ['title', 'description'] as const) {
    const text = labels[key];
    if (typeof text === 'string' && typeof copy[key] === 'string') copy[key] = text;
  }

  const sections = labels['sections'];
  const layout = copy['x-form-layout'];
  if (isTree(sections) && isObject(layout) && Array.isArray(layout['sections'])) {
    for (const section of layout['sections']) {
      if (!isObject(section) || typeof section['title'] !== 'string') continue;
      const text = sections[section['title']];
      if (typeof text === 'string') section['title'] = text;
    }
  }

  const propertyTree = labels['properties'];
  if (isObject(copy['properties']) && isTree(propertyTree)) {
    for (const [name, property] of Object.entries(copy['properties'])) {
      const fieldLabels = propertyTree[name];
      if (!isObject(property) || !isTree(fieldLabels)) continue;
      applyPropertyText(property, fieldLabels);
      const items = fieldLabels['items'];
      const options =
        stringMap(fieldLabels['enum']) ?? (isTree(items) ? stringMap(items['enum']) : null);
      if (options) enumLabelsOut[name] = options;
    }
  }
  return { schema: result, enumLabels: enumLabelsOut };
}

// ─── Participant consent (signals-dpg#1277) ──────────────────────────────────

/** One translated consent version: a document's `title`/`content`, or a statement. */
const ConsentTextSchema = z
  .object({
    title: z.string().optional(),
    content: z.string().optional(),
    statement: z.string().optional(),
  })
  .loose();

/**
 * A `locales/consent.<lang>.json` file beside `consent.json` (the same files
 * Signals reads). Text is keyed by document and version number, so a
 * translation only ever applies to the version it was made from.
 */
export const ConsentLocaleFileSchema = z
  .object({
    documents: z.record(z.string(), z.record(z.string(), ConsentTextSchema)).optional(),
  })
  .loose();
export type ConsentLocaleFile = z.infer<typeof ConsentLocaleFileSchema>;

const CONSENT_TEXT_KEYS = ['title', 'content', 'statement'] as const;

/**
 * Returns a copy of a participant `consent.json` with each version's text
 * replaced by its translation, where the translation has that exact version.
 *
 * Versions, dates and every other field are unchanged, so the consent a
 * participant records (document and version) is the same in every language.
 *
 * @param doc - The participant consent document.
 * @param translation - The language's `locales/consent.<lang>.json`, or undefined.
 * @returns The translated copy.
 */
export function localiseConsent<T extends object>(
  doc: T,
  translation: ConsentLocaleText | undefined,
): T {
  const result = structuredClone(doc);
  const copy: unknown = result;
  const translated = translation?.documents;
  if (!translated || !isObject(copy) || !isObject(copy['documents'])) return result;
  for (const [name, document] of Object.entries(copy['documents'])) {
    const byVersion = translated[name];
    if (!byVersion || !isObject(document) || !Array.isArray(document['versions'])) continue;
    for (const version of document['versions']) {
      if (!isObject(version)) continue;
      const text = byVersion[String(version['version'])];
      if (!text) continue;
      for (const key of CONSENT_TEXT_KEYS) {
        const value = text[key];
        if (typeof value === 'string' && value.trim() !== '' && typeof version[key] === 'string') {
          version[key] = value;
        }
      }
    }
  }
  return result;
}
