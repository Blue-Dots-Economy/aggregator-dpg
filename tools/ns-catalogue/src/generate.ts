/**
 * Builds, checks and writes the aggregator's notification-service catalogue
 * for every network and brand directory of a bluedots-schemas checkout.
 *
 * Part of the `ns-catalogue` tool. A directory gets a catalogue when it has
 * `schemas/aggregator/` and a matching aggregator `config/<network>[/<brand>]`.
 * The brand comes from this repo's `config/`, the copy from this tool's `copy/`.
 * A directory whose catalogue fails a check writes nothing.
 *
 * @module ns-catalogue
 */

import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { HexColorSchema } from '@aggregator-dpg/network-config/interface';
import { parse as parseYaml } from 'yaml';
import { z } from 'zod';
import { assertMessagesComplete, loadEmailMessageOverrides } from './legacy/messages.js';
import { setEmailBrand, type EmailBrand } from './legacy/shared.js';
import {
  catalogueErrors,
  nsTokensIn,
  type NsCatalogue,
  type NsPolicyEntry,
  type NsTemplateEntry,
} from './ns-rules.js';
import { AGGREGATOR_TEMPLATES, type AggregatorTemplate } from './templates.js';

/** File written into each directory, beside Signals' `ns-catalogue.json`. */
export const CATALOGUE_FILE = 'ns-catalogue.aggregator.json';

/** Every aggregator key carries it, so no key can clash with Signals' catalogue. */
const KEY_PREFIX = 'aggregator.';

const AGGREGATOR_CONFIG_FILE = 'aggregator.config.yaml';
const MESSAGES_FILE = 'messages.properties';

/** The brand fields the email shell needs; each must be set, and the colour must pass the live loader's rule. */
const BrandFileSchema = z.object({
  aggregator: z.object({
    brand: z.object({
      short_name: z.string().min(1),
      long_name: z.string().min(1),
      primary_color: HexColorSchema,
    }),
  }),
});

/** Orders strings by code unit, so the output does not depend on the locale. */
function byCodeUnit(a: string, b: string): number {
  if (a === b) return 0;
  return a < b ? -1 : 1;
}

/** One directory's outcome. */
export type DirResult =
  { dir: string; ok: true; catalogue: NsCatalogue } | { dir: string; ok: false; errors: string[] };

/** Where the inputs come from. */
export interface GenerateOptions {
  /** This repo's `config/` directory. */
  configRoot: string;
  /** This tool's `copy/` directory: the default copy and its network and brand layers. */
  copyRoot: string;
  /** Catalogue version written into every file. */
  version: string;
}

/**
 * Lists the sub-directory names of a directory.
 *
 * @param dir - Absolute path.
 */
function subdirs(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name);
}

/**
 * Tells whether a path is a directory.
 *
 * @param path - Absolute path.
 */
function isDir(path: string): boolean {
  return existsSync(path) && statSync(path).isDirectory();
}

/**
 * Finds the network and brand directories that get an aggregator catalogue.
 *
 * @param schemasDir - bluedots-schemas checkout.
 * @param configRoot - This repo's `config/` directory.
 * @returns Directories relative to both roots, e.g. `blue_dot/upsdm`, sorted.
 */
export function findDirectories(schemasDir: string, configRoot: string): string[] {
  const found: string[] = [];
  for (const network of subdirs(schemasDir)) {
    const brands = subdirs(join(schemasDir, network)).map((brand) => `${network}/${brand}`);
    for (const dir of [network, ...brands]) {
      if (isDir(join(schemasDir, dir, 'schemas', 'aggregator')) && isDir(join(configRoot, dir))) {
        found.push(dir);
      }
    }
  }
  return found.sort(byCodeUnit);
}

/**
 * Reads the email brand from the most specific `aggregator.config.yaml`.
 *
 * @param configRoot - This repo's `config/` directory.
 * @param dir - Network or `network/brand` directory.
 * @returns The brand, or the problems found.
 */
function readBrand(configRoot: string, dir: string): EmailBrand | string[] {
  const network = dir.split('/')[0] ?? dir;
  const file = [
    join(configRoot, dir, AGGREGATOR_CONFIG_FILE),
    join(configRoot, network, AGGREGATOR_CONFIG_FILE),
  ].find((candidate) => existsSync(candidate));
  if (!file) return [`${dir}: no ${AGGREGATOR_CONFIG_FILE}`];
  const parsed = BrandFileSchema.safeParse(parseYaml(readFileSync(file, 'utf8')));
  if (!parsed.success) {
    return parsed.error.issues.map((issue) => `${file}: ${issue.path.join('.')}: ${issue.message}`);
  }
  return parsed.data.aggregator.brand;
}

/**
 * Loads the copy layers for a directory: defaults, network, then brand.
 *
 * @param copyRoot - This tool's `copy/` directory.
 * @param dir - Network or `network/brand` directory.
 * @returns Problems with the copy; empty when it is complete and clean.
 */
async function loadCopy(copyRoot: string, dir: string): Promise<string[]> {
  const network = dir.split('/')[0] ?? dir;
  const layers = [join(copyRoot, network, MESSAGES_FILE)];
  if (dir !== network) layers.push(join(copyRoot, dir, MESSAGES_FILE));
  const warnings: string[] = [];
  try {
    await loadEmailMessageOverrides(join(copyRoot, MESSAGES_FILE), layers, (w) => warnings.push(w));
    assertMessagesComplete();
  } catch (e) {
    return [...warnings, e instanceof Error ? e.message : String(e)];
  }
  return warnings;
}

/**
 * Renders one template and checks its tokens against its fixed contract.
 *
 * @returns The catalogue entry, and any contract problem.
 */
function renderTemplate(template: AggregatorTemplate): {
  entry: NsTemplateEntry;
  errors: string[];
} {
  const { subject, html, text } = template.render();
  const entry: NsTemplateEntry = {
    channel: 'email',
    template_key: template.key,
    subject,
    body_html: html,
    body_text: text,
    variables: [...template.variables].sort((a, b) => byCodeUnit(a.name, b.name)),
  };
  const tokens = nsTokensIn(subject, html, text);
  const names = new Set(template.variables.map((v) => v.name));
  const missing = [...names].filter((n) => !tokens.has(n));
  const extra = [...tokens].filter((n) => !names.has(n));
  const errors =
    missing.length || extra.length
      ? [
          `${template.key}: tokens differ from the contract (missing: ${missing.join(', ') || 'none'}; extra: ${extra.join(', ') || 'none'})`,
        ]
      : [];
  return { entry, errors };
}

/**
 * Builds and checks one directory's catalogue.
 *
 * @param dir - Network or `network/brand` directory.
 * @param opts - Config root, copy root and version.
 * @returns The catalogue, or every problem found.
 */
export async function generateForDir(dir: string, opts: GenerateOptions): Promise<DirResult> {
  const brand = readBrand(opts.configRoot, dir);
  if (Array.isArray(brand)) return { dir, ok: false, errors: brand };
  const copyErrors = await loadCopy(opts.copyRoot, dir);
  if (copyErrors.length) return { dir, ok: false, errors: copyErrors };
  setEmailBrand(brand);

  const rendered = AGGREGATOR_TEMPLATES.map((t) => renderTemplate(t));
  const templates = rendered
    .map((r) => r.entry)
    .sort((a, b) => byCodeUnit(a.template_key, b.template_key));
  const policies: NsPolicyEntry[] = templates.map((t) => ({
    domain: null,
    event_type: t.template_key,
    mode: 'first_available',
    channels: [{ channel: 'email', template_key: t.template_key }],
  }));
  const catalogue: NsCatalogue = { version: opts.version, templates, policies };

  const errors = [
    ...rendered.flatMap((r) => r.errors),
    ...templates
      .filter((t) => !t.template_key.startsWith(KEY_PREFIX))
      .map((t) => `${t.template_key}: key lacks the ${KEY_PREFIX} prefix`),
    ...catalogueErrors(catalogue),
  ];
  return errors.length ? { dir, ok: false, errors } : { dir, ok: true, catalogue };
}

/** Orders object keys recursively, so regenerating gives the same bytes. */
function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((v) => sortKeys(v));
  if (value !== null && typeof value === 'object') {
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => byCodeUnit(a, b))
        .map(([k, v]) => [k, sortKeys(v)]),
    );
  }
  return value;
}

/** Serialises a catalogue as pretty-printed, key-sorted JSON with a trailing newline. */
export function stableJson(catalogue: NsCatalogue): string {
  return `${JSON.stringify(sortKeys(catalogue), null, 2)}\n`;
}

/**
 * Generates every directory's catalogue and writes the ones that pass.
 *
 * Directories run one at a time because the frozen renderers hold the active
 * copy and brand in module state.
 *
 * @param schemasDir - bluedots-schemas checkout.
 * @param opts - Config root, copy root and version.
 * @returns One result per directory.
 */
export async function generateForSchemasRepo(
  schemasDir: string,
  opts: GenerateOptions,
): Promise<DirResult[]> {
  const results: DirResult[] = [];
  for (const dir of findDirectories(schemasDir, opts.configRoot)) {
    const result = await generateForDir(dir, opts);
    if (result.ok)
      writeFileSync(join(schemasDir, dir, CATALOGUE_FILE), stableJson(result.catalogue));
    results.push(result);
  }
  return results;
}
