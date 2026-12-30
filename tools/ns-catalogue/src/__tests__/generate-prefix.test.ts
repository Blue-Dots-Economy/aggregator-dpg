import { describe, expect, it, vi } from 'vitest';
import { generateForDir } from '../generate.js';
import type * as Templates from '../templates.js';
import { REPO_CONFIG, REPO_COPY } from './helpers.js';

vi.mock('../templates.js', async (importOriginal) => {
  const original = await importOriginal<typeof Templates>();
  return {
    AGGREGATOR_TEMPLATES: [
      ...original.AGGREGATOR_TEMPLATES,
      {
        key: 'invite.plain',
        variables: [{ name: 'orgName', required: true, type: 'string' }],
        render: () => ({ subject: '{{orgName}}', html: '<p>{{orgName}}</p>', text: '{{orgName}}' }),
      },
    ],
  };
});

describe('generateForDir key prefix', () => {
  it('fails on a key without the aggregator prefix', async () => {
    const result = await generateForDir('blue_dot', {
      version: 'test',
      configRoot: REPO_CONFIG,
      copyRoot: REPO_COPY,
    });

    expect(result.ok ? [] : result.errors).toEqual([
      'invite.plain: key lacks the aggregator. prefix',
    ]);
  });
});
