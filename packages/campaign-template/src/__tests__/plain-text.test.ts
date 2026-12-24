import { describe, it, expect } from 'vitest';
import { toPlainText } from '../plain-text.js';

describe('toPlainText', () => {
  it.each([
    ['bold', 'We have an **update** and __news__.', 'We have an update and news.'],
    ['italics', 'An *important* and _quiet_ note.', 'An important and quiet note.'],
    ['strikethrough', 'Not ~~now~~ later.', 'Not now later.'],
    ['headings', '# Title\n\n## Sub', 'Title\n\nSub'],
    ['inline code', 'Run `npm test` now.', 'Run npm test now.'],
    ['a code block', '```\nline one\nline two\n```', 'line one\nline two'],
    ['a quote', '> quoted **text**', 'quoted text'],
    ['an escaped marker', 'Price \\*not\\* bold', 'Price *not* bold'],
  ])('removes the syntax of %s', (_case, markdown, expected) => {
    expect(toPlainText(markdown)).toBe(expected);
  });

  it('writes unordered list markers as bullets and keeps ordered numbers', () => {
    expect(toPlainText('- one\n- two\n  - nested\n\n3. third\n4. fourth')).toBe(
      '• one\n• two\n  • nested\n\n3. third\n4. fourth',
    );
  });

  it('writes a link as text (url), and a bare link once', () => {
    expect(toPlainText('See [the site](https://x.example) or https://y.example')).toBe(
      'See the site (https://x.example) or https://y.example',
    );
    expect(toPlainText('Mail <help@org.example>')).toBe('Mail help@org.example');
  });

  it('keeps paragraphs, soft line breaks and hard line breaks', () => {
    expect(toPlainText('first line\nsecond line  \nthird line\n\nnext paragraph')).toBe(
      'first line\nsecond line\nthird line\n\nnext paragraph',
    );
  });

  it('keeps HTML in the source as text', () => {
    expect(toPlainText('Hi <b>there</b>\n\n<script>alert(1)</script>')).toBe(
      'Hi <b>there</b>\n\n<script>alert(1)</script>',
    );
  });

  it('leaves placeholders untouched', () => {
    expect(toPlainText('Hi **{{first_name}}** {{last_name}}')).toBe(
      'Hi {{first_name}} {{last_name}}',
    );
  });

  it('flattens a table to one line per row', () => {
    expect(toPlainText('| a | b |\n|---|---|\n| 1 | **2** |')).toBe('a | b\n1 | 2');
  });

  it('returns an empty string for an empty or blank body', () => {
    expect(toPlainText('')).toBe('');
    expect(toPlainText('   \n\n')).toBe('');
  });
});
