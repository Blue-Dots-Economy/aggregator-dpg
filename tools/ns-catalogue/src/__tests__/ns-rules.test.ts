import { describe, expect, it } from 'vitest';
import {
  catalogueErrors,
  nsTokensIn,
  type NsCatalogue,
  type NsPolicyEntry,
  type NsTemplateEntry,
} from '../ns-rules.js';

function template(over: Partial<NsTemplateEntry> = {}): NsTemplateEntry {
  return {
    channel: 'email',
    template_key: 'aggregator.test',
    subject: 'Hi {{name}}',
    body_html: '<a href="{{link}}">Open</a>',
    body_text: 'Open {{link}}',
    variables: [
      { name: 'link', required: true, type: 'url' },
      { name: 'name', required: true, type: 'string' },
    ],
    ...over,
  };
}

function policy(over: Partial<NsPolicyEntry> = {}): NsPolicyEntry {
  return {
    domain: null,
    event_type: 'aggregator.test',
    mode: 'first_available',
    channels: [{ channel: 'email', template_key: 'aggregator.test' }],
    ...over,
  };
}

function catalogue(over: Partial<NsCatalogue> = {}): NsCatalogue {
  return { version: 'abc1234-20261224', templates: [template()], policies: [policy()], ...over };
}

describe('nsTokensIn', () => {
  it('collects valid tokens only, across texts', () => {
    expect(nsTokensIn('{{a}} {{ b }}', undefined, '{{c}}{{a}}')).toEqual(new Set(['a', 'c']));
  });
});

describe('catalogueErrors', () => {
  it('accepts a valid catalogue', () => {
    expect(catalogueErrors(catalogue())).toEqual([]);
  });

  it.each([
    ['an empty version', catalogue({ version: '' }), 'version'],
    ['a version over 64 characters', catalogue({ version: 'v'.repeat(65) }), 'version'],
    ['a version with a space', catalogue({ version: 'a b' }), 'version'],
    [
      'a template key that is not a slug',
      catalogue({ templates: [template({ template_key: 'Aggregator.Test' })] }),
      'template_key is not a slug',
    ],
    [
      'a duplicate template',
      catalogue({ templates: [template(), template()] }),
      'duplicate template',
    ],
    ['a duplicate policy', catalogue({ policies: [policy(), policy()] }), 'duplicate policy'],
    [
      'an event type over 64 characters',
      catalogue({ policies: [policy({ event_type: 'a'.repeat(65) })] }),
      'event_type is not a slug',
    ],
    [
      'a subject over 998 characters',
      catalogue({ templates: [template({ subject: `{{name}}${'x'.repeat(998)}` })] }),
      'subject too long',
    ],
    [
      'a reserved variable name',
      catalogue({
        templates: [
          template({
            subject: '{{constructor}} {{name}}',
            variables: [
              ...template().variables,
              { name: 'constructor', required: true, type: 'string' },
            ],
          }),
        ],
      }),
      'reserved',
    ],
  ])('refuses %s', (_label, c, message) => {
    expect(catalogueErrors(c).join('\n')).toContain(message);
  });

  it.each([
    ['a malformed token', template({ subject: 'Hi {{ name }} {{name}}' }), 'malformed token'],
    [
      'an undeclared token',
      template({ body_text: '{{link}} {{other}}' }),
      'undeclared tokens: other',
    ],
    [
      'a declared variable no text uses',
      template({
        variables: [...template().variables, { name: 'spare', required: true, type: 'string' }],
      }),
      'declared but unused: spare',
    ],
    [
      'a string variable in an href',
      template({
        variables: [
          { name: 'link', required: true, type: 'string' },
          ...template().variables.slice(1),
        ],
      }),
      'link is used in an href/src attribute and must be type url',
    ],
    ['an email with no subject', template({ subject: '' }), 'needs a subject and a body'],
  ])('refuses %s', (_label, t, message) => {
    expect(catalogueErrors(catalogue({ templates: [t] })).join('\n')).toContain(message);
  });

  it.each([
    ['no channels', policy({ channels: [] }), 'needs at least one channel'],
    [
      'a channel listed twice',
      policy({ channels: [...policy().channels, ...policy().channels] }),
      'channel email listed twice',
    ],
    [
      'a template the file does not hold',
      policy({ channels: [{ channel: 'email', template_key: 'aggregator.other' }] }),
      'no email template aggregator.other',
    ],
  ])('refuses a policy with %s', (_label, p, message) => {
    expect(catalogueErrors(catalogue({ policies: [p] })).join('\n')).toContain(message);
  });
});
