/**
 * notification-service's email rendering, copied for the golden and campaign
 * frame tests.
 *
 * Test helper of the `ns-catalogue` tool. Copied from notification-service
 * (`feature` branch): `src/lib/templates/render.ts` (`escapeHtml`,
 * `substitute`, `SUBJECT_BREAKS`, the email branch of `renderValidated`) and
 * `src/lib/templates/contract.ts` (`validateVariables`, `normalise` for
 * `string` and `url`), leaving out `raw`, which no aggregator variable uses.
 * Keep it a faithful copy: a golden difference is a
 * finding, not something to fix here.
 *
 * @module ns-catalogue
 */

import type { NsVariableSpec } from '@aggregator-dpg/ns-contracts/interface';
import type { NsTemplateEntry } from '../ns-rules.js';

const TOKEN = /\{\{(\w+)\}\}/g;

/** C0 controls, DEL, NEL and the Unicode line/paragraph separators. */
const SUBJECT_BREAKS = /[\x00-\x1f\x7f\u0085\u2028\u2029]+/g;

/** NS's HTML escaping for variable values. */
export function escapeHtml(s: string): string {
  return s
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function substitute(text: string, values: Record<string, string>, escape: boolean): string {
  return text.replace(TOKEN, (_m, name: string) => {
    const value = Object.prototype.hasOwnProperty.call(values, name) ? (values[name] ?? '') : '';
    return escape ? escapeHtml(value) : value;
  });
}

function normalise(spec: NsVariableSpec, s: string): string {
  if (spec.type !== 'url') return s;
  const url = new URL(s);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') {
    throw new Error(`${spec.name} must be http(s)`);
  }
  if (url.username || url.password) throw new Error(`${spec.name} host is not allowed`);
  return url.href === `${s}/` ? s : url.href;
}

function validateVariables(
  contract: readonly NsVariableSpec[],
  input: Record<string, string>,
): Record<string, string> {
  const names = new Set(contract.map((s) => s.name));
  const unknown = Object.keys(input).filter((k) => !names.has(k));
  if (unknown.length) throw new Error(`unknown variables: ${unknown.join(', ')}`);
  const out: Record<string, string> = {};
  for (const spec of contract) {
    const value = input[spec.name];
    if (value === undefined || value === '') {
      if (spec.required) throw new Error(`missing variable: ${spec.name}`);
      continue;
    }
    out[spec.name] = normalise(spec, value);
  }
  return out;
}

/**
 * What NS sends for an email template and a send's variables.
 *
 * @param input - Variables, by name.
 * @throws {Error} If a variable is unknown, missing or not a valid URL.
 */
export function renderNsEmail(
  t: NsTemplateEntry,
  input: Record<string, string>,
): { subject: string; html: string; text: string } {
  const values = validateVariables(t.variables, input);
  return {
    subject: substitute(t.subject, values, false).replace(SUBJECT_BREAKS, ' '),
    html: substitute(t.body_html, values, true),
    text: substitute(t.body_text, values, false),
  };
}
