/**
 * Shared setup for the `ns-catalogue` tool's tests: scratch bluedots-schemas
 * checkouts, and scratch copies of this repo's config and of the tool's copy.
 *
 * @module ns-catalogue
 */

import { cpSync, mkdirSync, mkdtempSync, rmSync, statSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { onTestFinished } from 'vitest';

/** Creates a scratch directory that is removed when the current test ends. */
function scratchDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

/** This repo's `config/`, as the generator reads it. */
export const REPO_CONFIG = fileURLToPath(new URL('../../../../config', import.meta.url));

/** This tool's `copy/`, as the generator reads it. */
export const REPO_COPY = fileURLToPath(new URL('../../copy', import.meta.url));

/** The directories that get an aggregator catalogue today. */
export const DIRECTORIES = [
  'blue_dot',
  'blue_dot/ka-dhwd',
  'blue_dot/up-gzb',
  'blue_dot/upsdm',
  'orange_dot',
  'orange_dot/onetac',
  'purple_dot',
  'purple_dot/alimco',
];

/**
 * Creates a scratch bluedots-schemas checkout with `schemas/aggregator/` in
 * each given directory, plus a root `schemas/aggregator/` and a network
 * without one, which the generator must skip.
 *
 * @param dirs - Directories that get `schemas/aggregator/`.
 * @returns The checkout's path.
 */
export function makeSchemasRepo(dirs: readonly string[] = DIRECTORIES): string {
  const root = scratchDir('ns-catalogue-schemas-');
  for (const dir of [...dirs, '.'])
    mkdirSync(join(root, dir, 'schemas', 'aggregator'), { recursive: true });
  mkdirSync(join(root, 'yellow_dot', 'schemas', 'participant'), { recursive: true });
  return root;
}

/**
 * Copies the brand files of this repo's config to a scratch directory a test
 * may change.
 *
 * @returns The scratch directory's path.
 */
export function makeConfigRoot(): string {
  const root = scratchDir('ns-catalogue-config-');
  cpSync(REPO_CONFIG, root, {
    recursive: true,
    filter: (src) => statSync(src).isDirectory() || src.endsWith('aggregator.config.yaml'),
  });
  return root;
}

/**
 * Copies the tool's email copy to a scratch directory a test may change.
 *
 * @returns The scratch directory's path.
 */
export function makeCopyRoot(): string {
  const root = scratchDir('ns-catalogue-copy-');
  cpSync(REPO_COPY, root, { recursive: true });
  return root;
}
