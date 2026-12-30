/**
 * Shows the aggregator's own registration forms (`registration.v1`,
 * `org-registration.v1`) in the UI language (signals-dpg#809).
 *
 * Translations sit in `schemas/aggregator/locales/<lang>.json` beside the form
 * files, as `{ "text": { "<English>": "<translation>" } }`. Files at the
 * default, network and brand levels are merged, the most specific winning,
 * matching how the form files themselves are resolved. Only display text is
 * replaced; field names, values and validation stay the same.
 *
 * @module apps/web/src/lib/aggregator-form-text.server
 */
import 'server-only';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { getLocale } from 'next-intl/server';
import type { RJSFSchema } from '@rjsf/utils';
import { aggregatorConfigRoots, aggregatorSchemaRelPaths } from './config-paths';
import { readJsonObject, readJsonSchema } from './json-object';
import { logger } from './logger';

/** Schema and UI schema keys whose string value is shown to the user. */
const TEXT_KEYS = new Set([
  'title',
  'description',
  'x-error-message',
  'ui:title',
  'ui:description',
  'ui:help',
  'ui:placeholder',
  'itemLabel',
]);

/** Language codes a locale file may have. */
const LOCALE_PATTERN = /^[a-z]{2,3}$/;

/**
 * Returns a copy of a schema or UI schema with its display text translated.
 *
 * Replaces the values of {@link TEXT_KEYS} and each entry of `ui:enumNames`
 * that the map has; everything else, including enum values, is unchanged.
 *
 * @param value - A JSON schema or RJSF UI schema.
 * @param text - English text → translation.
 * @returns The translated copy (a new structure; the input is not changed).
 */
export function translateFormText(value: unknown, text: Readonly<Record<string, string>>): unknown {
  const walk = (node: unknown): unknown => {
    if (Array.isArray(node)) return node.map(walk);
    const obj = readJsonObject(node);
    if (!obj) return node;
    const out: Record<string, unknown> = {};
    for (const [key, child] of Object.entries(obj)) {
      if (typeof child === 'string' && TEXT_KEYS.has(key)) {
        out[key] = text[child] ?? child;
      } else if (key === 'ui:enumNames' && Array.isArray(child)) {
        out[key] = child.map((name: unknown) =>
          typeof name === 'string' ? (text[name] ?? name) : name,
        );
      } else {
        out[key] = walk(child);
      }
    }
    return out;
  };
  return walk(value);
}

/**
 * Reads the merged form text for a language from every config level.
 *
 * @param locale - Language code.
 * @returns English text → translation; empty for English or when there are no files.
 */
export async function loadFormText(locale: string): Promise<Record<string, string>> {
  if (locale === 'en' || !LOCALE_PATTERN.test(locale)) return {};
  const roots = aggregatorConfigRoots();
  // Least specific first, so a brand's text wins over the network's and the default.
  const levels = aggregatorSchemaRelPaths(path.join('locales', `${locale}.json`)).reverse();
  const merged: Record<string, string> = {};
  for (const rel of levels) {
    const file = roots.map((root) => path.join(root, rel)).find((c) => existsSync(c));
    if (!file) continue;
    try {
      const parsed = readJsonObject(JSON.parse(await readFile(file, 'utf8')));
      const text = readJsonObject(parsed?.['text']) ?? {};
      for (const [english, translated] of Object.entries(text)) {
        if (typeof translated === 'string' && translated.trim() !== '')
          merged[english] = translated;
      }
    } catch (err) {
      // A broken translation file must not break the form: it shows English.
      logger.warn({
        operation: 'loadFormText',
        status: 'failure',
        error: err instanceof Error ? err.message : String(err),
        file,
      });
    }
  }
  return merged;
}

/**
 * Returns the UI language, or `en` outside a request (where next-intl has none).
 */
async function currentLocale(): Promise<string> {
  try {
    return await getLocale();
  } catch {
    // Outside a request scope there is no user language; the form shows English.
    return 'en';
  }
}

/**
 * Translates a form's schema and UI schema into the UI language.
 *
 * @param pair - The form as read from its files.
 * @returns The translated copy (the same content in English).
 */
export async function localiseFormPair(pair: {
  schema: RJSFSchema;
  uiSchema: Record<string, unknown>;
}): Promise<{ schema: RJSFSchema; uiSchema: Record<string, unknown> }> {
  const text = await loadFormText(await currentLocale());
  if (Object.keys(text).length === 0) return pair;
  return {
    schema: readJsonSchema(translateFormText(pair.schema, text)) ?? pair.schema,
    uiSchema: readJsonObject(translateFormText(pair.uiSchema, text)) ?? pair.uiSchema,
  };
}
