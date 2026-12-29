import { beforeAll, describe, expect, it } from 'vitest';
import { generateForDir } from '../generate.js';
import type { NsTemplateEntry } from '../ns-rules.js';
import { REPO_CONFIG, REPO_COPY } from './helpers.js';
import { renderNsEmail } from './ns-render.js';

describe('campaign frame', () => {
  let frame: NsTemplateEntry;

  beforeAll(async () => {
    const result = await generateForDir('blue_dot', {
      configRoot: REPO_CONFIG,
      copyRoot: REPO_COPY,
      version: 'test',
    });
    if (!result.ok) throw new Error(result.errors.join('\n'));
    const found = result.catalogue.templates.find(
      (t) => t.template_key === 'aggregator.campaign.message',
    );
    if (!found) throw new Error('no campaign frame');
    frame = found;
  });

  it('is the shell with the subject as the heading, the body, and the shell footer', () => {
    expect(frame.subject).toBe('{{subject}}');
    expect(frame.body_html).toMatchSnapshot();
    expect(frame.body_text).toBe(
      '{{subject}}\n\n{{body}}\n\nSent by Blue Dots Aggregator Portal. If you received this in error, ignore it.\n',
    );
    expect(frame.body_html.match(/Sent by/g)).toHaveLength(1);
  });

  it('renders a body as text, keeping its line breaks', () => {
    const body =
      'Hello <b>Asha</b>,\n\n<script>alert(1)</script>\nRegister: https://example.org/r?a=1&b=2';
    const out = renderNsEmail(frame, { subject: 'Jobs <fair> & more', body });

    expect(out.html).toContain(
      'white-space:pre-wrap;">Hello &lt;b&gt;Asha&lt;/b&gt;,\n\n&lt;script&gt;alert(1)&lt;/script&gt;\nRegister: https://example.org/r?a=1&amp;b=2</p>',
    );
    expect(out.html).toContain('\n  Jobs &lt;fair&gt; &amp; more\n</h1>');
    expect(out.html).not.toContain('<script>');
    expect(out.subject).toBe('Jobs <fair> & more');
    expect(out.text).toContain(`Jobs <fair> & more\n\n${body}\n\nSent by`);
  });
});
