/**
 * Test helper for the migration integration suites (`@aggregator-dpg/api`):
 * writes a migrations folder holding the shipped journal up to a given index,
 * so a suite can upgrade a database to the state it tests and no further.
 *
 * @module @aggregator-dpg/api
 */
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** The shipped migrations folder. */
export const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../drizzle/migrations',
);

/** 0040: the last migration before 0041 removes the Default org, which these suites seed into. */
export const LAST_WITH_DEFAULT_ORG_IDX = 40;

interface JournalEntry {
  idx: number;
  tag: string;
}

/**
 * Writes `<dir>/migrations-<lastIdx>` holding the shipped migrations up to and
 * including `lastIdx`, and returns its path.
 *
 * @param dir - An existing scratch directory.
 * @param lastIdx - The journal index of the last migration to include.
 */
export async function migrationsUpTo(dir: string, lastIdx: number): Promise<string> {
  const journal = JSON.parse(
    await readFile(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'),
  ) as { entries: JournalEntry[] } & Record<string, unknown>;
  const entries = journal.entries.filter((e) => e.idx <= lastIdx);
  const folder = path.join(dir, `migrations-${lastIdx}`);
  await mkdir(path.join(folder, 'meta'), { recursive: true });
  for (const e of entries) {
    await copyFile(path.join(MIGRATIONS_DIR, `${e.tag}.sql`), path.join(folder, `${e.tag}.sql`));
  }
  await writeFile(
    path.join(folder, 'meta/_journal.json'),
    JSON.stringify({ ...journal, entries }, null, 2),
  );
  return folder;
}
