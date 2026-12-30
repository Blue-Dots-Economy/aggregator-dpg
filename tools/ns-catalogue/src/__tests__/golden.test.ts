import { readdirSync, readFileSync } from 'node:fs';
import { beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { generateForDir } from '../generate.js';
import type { NsCatalogue } from '../ns-rules.js';
import { REPO_CONFIG, REPO_COPY } from './helpers.js';
import { escapeHtml, renderNsEmail } from './ns-render.js';

/**
 * Golden test: each fixture holds an email the live API or worker renderer
 * produced for `blue_dot` from real sample values, captured when the legacy
 * copy was frozen. NS substituting the same values into the generated
 * template must give the same bytes, except for the known differences below.
 * Sample URLs are in the form NS normalises them to.
 */

const RenderedSchema = z.object({ subject: z.string(), html: z.string(), text: z.string() });
type Rendered = z.infer<typeof RenderedSchema>;

const FixtureSchema = z.object({
  template_key: z.string(),
  values: z.record(z.string(), z.string()),
  live: RenderedSchema,
});

const FIXTURE_DIR = new URL('./fixtures/live/', import.meta.url);
const fixtures = readdirSync(FIXTURE_DIR).map((file) => ({
  name: file.replace(/\.json$/, ''),
  ...FixtureSchema.parse(JSON.parse(readFileSync(new URL(file, FIXTURE_DIR), 'utf8'))),
}));

/** Each maps NS's output to today's bytes; the fixture must differ without it. */
const KNOWN_DIFFERENCES: Record<string, (ns: Rendered) => Rendered> = {
  // Case text parts: `toPlainText` collapses spaces after substitution.
  'org-admin-action': (ns) => ({ ...ns, text: ns.text.replace('website  and', 'website and') }),
  // Support subject: `oneLine()` collapses repeated spaces in the name. The
  // subject is also the HTML preheader and the first line of the text.
  'support-request-with-attachments': (ns) => {
    const subject = ns.subject.replace(/ {2,}/g, ' ');
    return {
      subject,
      html: ns.html.replace(escapeHtml(ns.subject), escapeHtml(subject)),
      text: ns.text.replace(ns.subject, subject),
    };
  },
  // Export HTML: NS escapes `"` and `'`; today's `esc()` does not.
  'export-ready': (ns) => ({
    ...ns,
    html: ns.html.replaceAll('&quot;', '"').replaceAll('&#39;', "'"),
  }),
};

describe('generated templates against the live renderers', () => {
  let catalogue: NsCatalogue;

  beforeAll(async () => {
    const result = await generateForDir('blue_dot', {
      configRoot: REPO_CONFIG,
      copyRoot: REPO_COPY,
      version: 'test',
    });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    catalogue = result.catalogue;
  });

  it('has a fixture for every template except the new campaign frame', () => {
    const keys = catalogue.templates
      .map((t) => t.template_key)
      .filter((k) => k !== 'aggregator.campaign.message');
    expect(fixtures.map((f) => f.template_key).sort()).toEqual(keys);
  });

  it.each(fixtures)('$name matches today’s email', ({ name, template_key, values, live }) => {
    const template = catalogue.templates.find((t) => t.template_key === template_key);
    if (!template) throw new Error(`no template ${template_key}`);
    const ns = renderNsEmail(template, values);
    const known = KNOWN_DIFFERENCES[name];
    if (known) {
      expect(ns).not.toEqual(live);
      expect(known(ns)).toEqual(live);
    } else {
      expect(ns).toEqual(live);
    }
  });
});
