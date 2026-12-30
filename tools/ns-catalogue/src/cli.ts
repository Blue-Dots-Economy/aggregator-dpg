/**
 * Command line for the generator:
 * `pnpm --filter ns-catalogue generate <schemasRepoDir> [--version <v>]`.
 *
 * Part of the `ns-catalogue` tool. Writes `ns-catalogue.aggregator.json` into
 * every matching directory of a bluedots-schemas checkout. It is run by hand
 * and its output is committed to bluedots-schemas. A directory that fails a
 * check is not written, and the command exits 1.
 *
 * @module ns-catalogue
 */

import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { CATALOGUE_FILE, generateForSchemasRepo, stableJson } from './generate.js';

const USAGE = 'usage: pnpm --filter ns-catalogue generate <schemasRepoDir> [--version <v>]';

/** Local `git` call; it never waits on the network. */
const GIT_TIMEOUT_MS = 10_000;

/** Root-owned directories `git` is looked up in, so a writable directory on the caller's PATH cannot supply it. */
const GIT_SEARCH_PATH = '/usr/bin:/bin';

/**
 * Builds the default version, `<schemas short sha>-<yyyymmdd>` (UTC date).
 *
 * @param schemasDir - bluedots-schemas checkout.
 * @throws {Error} If `git` cannot be run or cannot read the checkout's commit.
 */
export function defaultVersion(schemasDir: string, now: Date): string {
  const sha = execFileSync('git', ['-C', schemasDir, 'rev-parse', '--short', 'HEAD'], {
    encoding: 'utf8',
    timeout: GIT_TIMEOUT_MS,
    stdio: ['ignore', 'pipe', 'pipe'],
    env: { ...process.env, PATH: GIT_SEARCH_PATH, LC_ALL: 'C' },
  }).trim();
  return `${sha}-${now.toISOString().slice(0, 10).replaceAll('-', '')}`;
}

/**
 * Explains why {@link defaultVersion} failed, so the user can fix it or pass `--version`.
 *
 * `git` runs with `LC_ALL=C`, so its messages are in English.
 *
 * @param error - What `execFileSync` threw.
 */
export function gitFailure(schemasDir: string, error: unknown): string {
  if (error instanceof Error && 'code' in error && error.code === 'ENOENT') {
    return `git was not found in ${GIT_SEARCH_PATH}; install it or pass --version`;
  }
  const stderr =
    error instanceof Error && 'stderr' in error && typeof error.stderr === 'string'
      ? error.stderr.trim()
      : '';
  if (stderr.includes('not a git repository')) {
    return `${schemasDir} is not a git checkout; pass --version`;
  }
  return `git failed in ${schemasDir}: ${stderr || String(error)}; pass --version`;
}

/**
 * Runs the generator.
 *
 * @param argv - Arguments after the script name.
 * @param opts - Working directory, config and copy roots, and output sink.
 * @returns The exit code: 0 when every directory was written, 1 on a failure, 2 on bad usage.
 */
export async function runCli(
  argv: readonly string[],
  opts: {
    cwd: string;
    configRoot: string;
    copyRoot: string;
    print: (line: string) => void;
    now: Date;
  },
): Promise<number> {
  const args = [...argv];
  const at = args.indexOf('--version');
  const version = at === -1 ? undefined : args.splice(at, 2)[1];
  const [dirArg] = args;
  if (args.length !== 1 || dirArg === undefined || (at !== -1 && !version)) {
    opts.print(USAGE);
    return 2;
  }
  const schemasDir = resolve(opts.cwd, dirArg);

  let resolvedVersion: string;
  try {
    resolvedVersion = version ?? defaultVersion(schemasDir, opts.now);
  } catch (e) {
    opts.print(gitFailure(schemasDir, e));
    return 1;
  }

  const results = await generateForSchemasRepo(schemasDir, {
    configRoot: opts.configRoot,
    copyRoot: opts.copyRoot,
    version: resolvedVersion,
  });
  if (results.length === 0) {
    opts.print(`${schemasDir}: no directory has schemas/aggregator/ and a matching config`);
    return 1;
  }
  for (const r of results) {
    if (r.ok) {
      const bytes = Buffer.byteLength(stableJson(r.catalogue));
      opts.print(
        `${r.dir}/${CATALOGUE_FILE}: ${r.catalogue.templates.length} templates, ${r.catalogue.policies.length} policies, ${bytes} bytes`,
      );
    } else {
      opts.print(`${r.dir}: NOT written`);
      for (const e of r.errors) opts.print(`  error: ${e}`);
    }
  }
  return results.every((r) => r.ok) ? 0 : 1;
}
