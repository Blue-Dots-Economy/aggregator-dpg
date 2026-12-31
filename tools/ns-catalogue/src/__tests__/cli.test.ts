import { execFileSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { gitFailure, runCli } from '../cli.js';
import { CATALOGUE_FILE } from '../generate.js';
import { makeCopyRoot, makeSchemasRepo, REPO_CONFIG, REPO_COPY } from './helpers.js';

const NOW = new Date('2026-12-24T10:00:00Z');

/**
 * Runs the command and collects what it prints.
 *
 * @param argv - Arguments after the script name.
 * @param copyRoot - Copy root the generator reads.
 */
async function run(
  argv: string[],
  copyRoot = REPO_COPY,
): Promise<{ code: number; lines: string[] }> {
  const lines: string[] = [];
  const code = await runCli(argv, {
    cwd: '/',
    configRoot: REPO_CONFIG,
    copyRoot,
    print: (l) => lines.push(l),
    now: NOW,
  });
  return { code, lines };
}

describe('runCli', () => {
  it('writes every directory and reports its size', async () => {
    const schemas = makeSchemasRepo(['blue_dot', 'blue_dot/upsdm']);
    const { code, lines } = await run([schemas, '--version', 'test']);

    expect(code).toBe(0);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toMatch(
      /^blue_dot\/ns-catalogue\.aggregator\.json: 13 templates, 13 policies, \d+ bytes$/,
    );
  });

  it('defaults the version to the schemas short sha and the UTC date', async () => {
    const schemas = makeSchemasRepo(['blue_dot']);
    const git = (...args: string[]) =>
      execFileSync(
        'git',
        ['-C', schemas, '-c', 'user.name=t', '-c', 'user.email=t@example.org', ...args],
        {
          encoding: 'utf8',
        },
      ).trim();
    git('init', '-q');
    git('commit', '-q', '--allow-empty', '-m', 'init');
    const sha = git('rev-parse', '--short', 'HEAD');

    expect(await run([schemas])).toMatchObject({ code: 0 });
    const written = JSON.parse(readFileSync(join(schemas, 'blue_dot', CATALOGUE_FILE), 'utf8'));
    expect(written.version).toBe(`${sha}-20261224`);
  });

  it('exits 1 and writes nothing for a failing directory', async () => {
    const schemas = makeSchemasRepo(['blue_dot']);
    const copy = makeCopyRoot();
    writeFileSync(join(copy, 'blue_dot/messages.properties'), 'typo.key=x\n');
    const { code, lines } = await run([schemas, '--version', 'test'], copy);

    expect(code).toBe(1);
    expect(lines[0]).toBe('blue_dot: NOT written');
    expect(existsSync(join(schemas, 'blue_dot', CATALOGUE_FILE))).toBe(false);
  });

  it('exits 1 when no directory matches', async () => {
    expect(await run([makeSchemasRepo([]), '--version', 'test'])).toMatchObject({ code: 1 });
  });

  it('exits 1 without --version outside a git checkout', async () => {
    const { code, lines } = await run([makeSchemasRepo(['blue_dot'])]);

    expect(code).toBe(1);
    expect(lines[0]).toContain('is not a git checkout; pass --version');
  });

  it("exits 1 with git's message when the checkout has no commit", async () => {
    const schemas = makeSchemasRepo(['blue_dot']);
    execFileSync('git', ['-C', schemas, 'init', '-q']);
    const { code, lines } = await run([schemas]);

    expect(code).toBe(1);
    expect(lines[0]).toBe(
      `git failed in ${schemas}: fatal: Needed a single revision; pass --version`,
    );
  });

  it.each([[[]], [['a', 'b']], [['a', '--version']]])(
    'prints usage and exits 2 for %j',
    async (argv) => {
      expect(await run(argv)).toEqual({ code: 2, lines: [expect.stringContaining('usage:')] });
    },
  );
});

describe('gitFailure', () => {
  it('reports git missing from the search path', () => {
    const missing = Object.assign(new Error('spawnSync git ENOENT'), { code: 'ENOENT' });

    expect(gitFailure('/s', missing)).toBe(
      'git was not found in /usr/bin:/bin; install it or pass --version',
    );
  });
});
