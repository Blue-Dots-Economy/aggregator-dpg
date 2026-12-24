/**
 * The notification-service catalogue format and the rules NS applies to a
 * seeded catalogue, copied so the generator can check its own output.
 *
 * Part of the `ns-catalogue` tool. Ported from signals-dpg
 * `tools/ns-catalogue/src/ns_rules.ts` and checked against notification-service
 * (`feature` branch):
 *   - `src/lib/catalogue/schema.ts` — catalogue schema, slugs, size caps, duplicates;
 *   - `src/lib/templates/contract.ts` — variable shape and the token/contract match;
 *   - `src/lib/templates/validate.ts` — the email branch of `validateForPublish`;
 *   - `src/lib/policies/repo.ts` — `validatePolicy`.
 *
 * NS refuses the whole file when it breaks the schema, and seeds an entry that
 * breaks a publish rule as a draft. Both are errors here.
 *
 * @module ns-catalogue
 */

/** One variable of a template's contract. */
export interface NsVariableSpec {
  name: string;
  required: boolean;
  type: 'string' | 'url';
  sensitive?: true;
}

/** One email template entry. `locale` is left out so NS applies its default. */
export interface NsTemplateEntry {
  channel: 'email';
  template_key: string;
  subject: string;
  body_html: string;
  body_text: string;
  variables: NsVariableSpec[];
}

/** One policy entry. */
export interface NsPolicyEntry {
  domain: null;
  event_type: string;
  mode: 'first_available';
  channels: Array<{ channel: 'email'; template_key: string }>;
}

/** One catalogue file. */
export interface NsCatalogue {
  version: string;
  templates: NsTemplateEntry[];
  policies: NsPolicyEntry[];
}

/** The catalogue `version` pattern. */
export const VERSION_PATTERN = /^[A-Za-z0-9._-]{1,64}$/;
const SLUG = /^[a-z0-9_.-]+$/;
const VARIABLE_NAME = /^\w+$/;
const TOKEN = /\{\{(\w+)\}\}/g;
const VALID_TOKEN = /\{\{\w+\}\}/g;
const URL_ATTR = /\b(?:href|src)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/gi;

/** NS schema limits (`schema.ts`, `contract.ts`). */
const LIMITS = {
  entries: 500,
  templateKey: 128,
  eventType: 64,
  channel: 32,
  subject: 998,
  bodyHtml: 200_000,
  bodyText: 10_000,
  variables: 50,
  variableName: 64,
  policyChannels: 10,
} as const;

/**
 * Tells whether a value is a slug within a length limit.
 *
 * @param value - Candidate slug.
 * @param max - Maximum length.
 */
function slugOk(value: string, max: number): boolean {
  return SLUG.test(value) && value.length <= max;
}

/**
 * Collects the tokens NS sees in some texts (`contract.ts` `tokensIn`).
 *
 * @param texts - Subject and bodies.
 * @returns Token names.
 */
export function nsTokensIn(...texts: (string | undefined)[]): Set<string> {
  const found = new Set<string>();
  for (const text of texts) {
    if (!text) continue;
    for (const m of text.matchAll(TOKEN)) if (m[1] !== undefined) found.add(m[1]);
  }
  return found;
}

/**
 * Tells whether a text holds a stray `{{` or `}}` outside a valid token
 * (`validate.ts` `checkNoMalformedTokens`).
 *
 * @param text - Subject or body.
 */
function hasMalformedToken(text: string): boolean {
  const rest = text.replace(VALID_TOKEN, '');
  return rest.includes('{{') || rest.includes('}}');
}

/**
 * Applies the email publish rules to one template.
 *
 * @returns Problems; empty when NS would publish it.
 */
export function emailPublishErrors(t: NsTemplateEntry): string[] {
  const errors: string[] = [];
  const where = `${t.channel}/${t.template_key}`;
  if (!t.subject || (!t.body_html && !t.body_text)) {
    errors.push(`${where}: email needs a subject and a body`);
    return errors;
  }
  if ([t.subject, t.body_html, t.body_text].some((text) => hasMalformedToken(text))) {
    errors.push(`${where}: malformed token`);
  }
  const tokens = nsTokensIn(t.subject, t.body_html, t.body_text);
  const declared = new Set(t.variables.map((v) => v.name));
  const undeclared = [...tokens].filter((n) => !declared.has(n));
  if (undeclared.length) errors.push(`${where}: undeclared tokens: ${undeclared.join(', ')}`);
  const unused = [...declared].filter((n) => !tokens.has(n));
  if (unused.length) errors.push(`${where}: declared but unused: ${unused.join(', ')}`);
  const byName = new Map(t.variables.map((v) => [v.name, v]));
  for (const m of t.body_html.matchAll(URL_ATTR)) {
    const value = m[1] ?? m[2] ?? m[3] ?? '';
    for (const tok of value.matchAll(VALID_TOKEN)) {
      const name = tok[0].slice(2, -2);
      if (byName.get(name)?.type !== 'url') {
        errors.push(`${where}: ${name} is used in an href/src attribute and must be type url`);
      }
    }
  }
  return errors;
}

/**
 * Applies the catalogue schema rules; a break here makes NS refuse the whole file.
 *
 * @returns Problems; empty when NS would load the file.
 */
export function catalogueSchemaErrors(c: NsCatalogue): string[] {
  const errors: string[] = [];
  if (!VERSION_PATTERN.test(c.version)) {
    errors.push(`version "${c.version}" is not [A-Za-z0-9._-]{1,64}`);
  }
  if (c.templates.length > LIMITS.entries) errors.push(`more than ${LIMITS.entries} templates`);
  if (c.policies.length > LIMITS.entries) errors.push(`more than ${LIMITS.entries} policies`);

  const seenT = new Set<string>();
  c.templates.forEach((t, i) => {
    const where = `templates.${i} (${t.channel}/${t.template_key})`;
    if (!slugOk(t.template_key, LIMITS.templateKey))
      errors.push(`${where}: template_key is not a slug`);
    if (t.subject.length > LIMITS.subject) errors.push(`${where}: subject too long`);
    if (t.body_html.length > LIMITS.bodyHtml) errors.push(`${where}: body_html too long`);
    if (t.body_text.length > LIMITS.bodyText) errors.push(`${where}: body_text too long`);
    if (t.variables.length > LIMITS.variables) errors.push(`${where}: too many variables`);
    const names = t.variables.map((v) => v.name);
    if (new Set(names).size !== names.length)
      errors.push(`${where}: variable names must be unique`);
    for (const v of t.variables) {
      if (!VARIABLE_NAME.test(v.name) || v.name.length > LIMITS.variableName) {
        errors.push(`${where}: bad variable name ${v.name}`);
      }
      if (v.name in Object.prototype) errors.push(`${where}: variable name ${v.name} is reserved`);
    }
    // NS's duplicate key: channel, key, locale, provider; locale and provider are absent.
    const k = [t.channel, t.template_key, '', ''].join('\u0000');
    if (seenT.has(k)) errors.push(`${where}: duplicate template`);
    seenT.add(k);
  });

  const seenP = new Set<string>();
  c.policies.forEach((p, i) => {
    const where = `policies.${i} (${p.event_type})`;
    if (!slugOk(p.event_type, LIMITS.eventType)) errors.push(`${where}: event_type is not a slug`);
    if (p.channels.length > LIMITS.policyChannels) errors.push(`${where}: too many channels`);
    for (const ch of p.channels) {
      if (!slugOk(ch.template_key, LIMITS.templateKey)) {
        errors.push(`${where}: channel template_key is not a slug`);
      }
    }
    const k = ['', p.event_type].join('\u0000');
    if (seenP.has(k)) errors.push(`${where}: duplicate policy`);
    seenP.add(k);
  });
  return errors;
}

/**
 * Applies the policy publish rules (`policies/repo.ts` `validatePolicy`) for
 * the templates in the same file.
 *
 * @returns Problems; empty when NS would publish every policy.
 */
export function policyPublishErrors(c: NsCatalogue): string[] {
  const templates = new Set(c.templates.map((t) => `${t.channel}/${t.template_key}`));
  return c.policies.flatMap((p) => {
    const where = `policy ${p.event_type}`;
    if (p.channels.length === 0) return [`${where}: needs at least one channel`];
    const errors: string[] = [];
    const seen = new Set<string>();
    for (const ch of p.channels) {
      if (seen.has(ch.channel)) errors.push(`${where}: channel ${ch.channel} listed twice`);
      seen.add(ch.channel);
      if (!templates.has(`${ch.channel}/${ch.template_key}`)) {
        errors.push(`${where}: no ${ch.channel} template ${ch.template_key}`);
      }
    }
    return errors;
  });
}

/**
 * Applies every schema and publish rule NS has for a catalogue file.
 *
 * @returns Problems; empty when NS would load the file and publish every entry.
 */
export function catalogueErrors(c: NsCatalogue): string[] {
  return [
    ...catalogueSchemaErrors(c),
    ...c.templates.flatMap((t) => emailPublishErrors(t)),
    ...policyPublishErrors(c),
  ];
}
