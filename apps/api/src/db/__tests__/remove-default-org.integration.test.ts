/**
 * Integration test for migration 0041 (remove the Default organisation)
 * against a live Postgres. Each case gets its own scratch database at 0040,
 * seeds the state under test, then applies the remaining migrations: an empty
 * Default org is deleted (cascading rows go, consent rows stay unlinked), a
 * Default org still referenced by a coordinator or by history rows refuses
 * with counts and changes nothing, an already-removed Default org is a no-op,
 * and a fresh install ends with no Default org.
 *
 * Skipped unless `INTEGRATION_DATABASE_URL` is set; the URL is only used to
 * CREATE / DROP scratch databases (`rmdef_<random>`), so its role needs
 * CREATEDB.
 *
 * @module @aggregator-dpg/api
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { _setDbClients, closeDb, getPool } from '../client.js';
import { dbRootIdpRecorder } from '../../services/organisation-root.js';

const adminUrl = process.env.INTEGRATION_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

const MIGRATIONS_DIR = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../../drizzle/migrations',
);
/** 0040 `user_identities_user_type`: the state before this migration. */
const LAST_BEFORE_IDX = 40;
const MIGRATION_TAG = '0041_remove_default_org';
const TIMEOUT_MS = 120_000;

interface JournalEntry {
  idx: number;
  tag: string;
}

async function one<T extends Record<string, unknown>>(
  db: pg.Pool,
  sql: string,
  params: unknown[] = [],
): Promise<T> {
  const r = await db.query(sql, params);
  return r.rows[0] as T;
}

/** The error text and its causes, joined, so a wrapped driver error matches. */
function messages(e: unknown): string {
  const parts: string[] = [];
  let cur: unknown = e;
  for (let depth = 0; cur instanceof Error && depth < 5; depth++) {
    parts.push(cur.message);
    cur = cur.cause;
  }
  return parts.join(' | ');
}

suite('remove the Default org (migration 0041) — integration', () => {
  let admin: pg.Client;
  let tmpDir: string;
  let beforeFolder: string;
  let journalLength: number;
  const dbs: { name: string; url: string; pool: pg.Pool }[] = [];

  /** Creates a scratch database migrated to `folder` and returns its pool. */
  async function scratch(folder: string): Promise<pg.Pool> {
    const name = `rmdef_${randomBytes(4).toString('hex')}`;
    await admin.query(`CREATE DATABASE ${name}`);
    const url = new URL(adminUrl!);
    url.pathname = `/${name}`;
    const pool = new pg.Pool({
      connectionString: url.toString(),
      max: 4,
      options: '-c aggregator_dpg.network=blue_dot',
    });
    // Teardown force-drops the database; swallow the 57P01 it sends.
    pool.on('error', () => undefined);
    dbs.push({ name, url: url.toString(), pool });
    await migrate(drizzle(pool), { migrationsFolder: folder });
    return pool;
  }

  const upgrade = (pool: pg.Pool) => migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR });

  /** The upgrade's error, or `null` when it succeeded. */
  const refusal = (pool: pg.Pool) =>
    upgrade(pool).then(
      () => null,
      (e: unknown) => e,
    );

  const orgId = async (pool: pg.Pool, slug: string) =>
    (await pool.query<{ id: string }>('SELECT id FROM organisations WHERE slug = $1', [slug]))
      .rows[0]?.id;

  /** Inserts an active aggregator org under the root and returns its id. */
  async function seedOrg(pool: pg.Pool, slug: string): Promise<string> {
    const r = await one<{ id: string }>(
      pool,
      `INSERT INTO organisations (slug, name, org_type, parent_id, org_owner, status, profile,
                                  created_by, updated_by)
       SELECT $1, $1, 'aggregator', r.id, r.org_owner, 'active', '{}'::jsonb, 'test', 'test'
         FROM organisations r WHERE r.org_type = 'network_facilitator'
       RETURNING id`,
      [slug],
    );
    return r.id;
  }

  /** Inserts a coordinator in the given org and returns its id. */
  async function seedCoordinator(
    pool: pg.Pool,
    email: string,
    org: string,
    status = 'active',
  ): Promise<string> {
    await pool.query(
      `INSERT INTO contact (id, email, phone, name) VALUES (contact_id_of($1, NULL), $1, NULL, $1)`,
      [email],
    );
    const r = await one<{ id: string }>(
      pool,
      `INSERT INTO users (contact_id, user_type, status, org_id, signalstack_org_slug,
                          signalstack_org_name, profile, created_by, updated_by)
       VALUES (contact_id_of($1, NULL), 'coordinator', $2, $3, 'ss-' || md5($1), 'SS', '{}'::jsonb,
               'test', 'test')
       RETURNING id`,
      [email, status, org],
    );
    return r.id;
  }

  /** Inserts one bulk onboarding batch; its org_id is filled from the user's org. */
  const seedBatch = (pool: pg.Pool, userId: string) =>
    pool.query(
      `INSERT INTO onboarding (user_id, signalstack_org_slug, source, period_start, period_end,
                               total, passed)
       VALUES ($1, 'ss', 'bulk', now(), now(), 5, 5)`,
      [userId],
    );

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    const journal = JSON.parse(
      await readFile(path.join(MIGRATIONS_DIR, 'meta/_journal.json'), 'utf8'),
    ) as { entries: JournalEntry[] } & Record<string, unknown>;
    expect(journal.entries.some((e) => e.tag === MIGRATION_TAG)).toBe(true);
    journalLength = journal.entries.length;
    const older = journal.entries.filter((e) => e.idx <= LAST_BEFORE_IDX);
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'remove-default-org-'));
    beforeFolder = path.join(tmpDir, 'migrations');
    await mkdir(path.join(beforeFolder, 'meta'), { recursive: true });
    for (const e of older) {
      await copyFile(
        path.join(MIGRATIONS_DIR, `${e.tag}.sql`),
        path.join(beforeFolder, `${e.tag}.sql`),
      );
    }
    await writeFile(
      path.join(beforeFolder, 'meta/_journal.json'),
      JSON.stringify({ ...journal, entries: older }, null, 2),
    );
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const { name, pool } of dbs) {
      await pool.end().catch(() => undefined);
      await admin?.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`).catch(() => undefined);
    }
    await admin?.end().catch(() => undefined);
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it(
    'a fresh install ends with the root and no Default org',
    async () => {
      const pool = await scratch(MIGRATIONS_DIR);
      expect(await orgId(pool, 'default')).toBeUndefined();
      const root = await one<{ n: string }>(
        pool,
        `SELECT count(*)::text AS n FROM organisations WHERE org_type = 'network_facilitator'`,
      );
      expect(root.n).toBe('1');
    },
    TIMEOUT_MS,
  );

  it(
    'deletes an empty Default org; cascading rows go, consent rows stay unlinked, other orgs stay',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      expect(def).toBeDefined();
      const acme = await seedOrg(pool, 'acme');
      const coord = await seedCoordinator(pool, 'a1@test.local', acme);
      await seedBatch(pool, coord);
      // A grant scoped to the Default org (cascade) and an org consent row (SET NULL).
      await pool.query(
        `INSERT INTO user_role (user_id, role_key, org_id) VALUES ($1, 'data_export', $2)`,
        [coord, def],
      );
      await pool.query(
        `INSERT INTO consent_record (subject_type, subject_id, terms_version, privacy_version,
                                     network, source, accepted_at, org_id)
         VALUES ('organisation', $1, 1, 1, 'blue_dot', 'registration', now(), $1)`,
        [def],
      );
      const ownerBefore = await one<{ org_owner: string }>(
        pool,
        `SELECT org_owner FROM organisations WHERE org_type = 'network_facilitator'`,
      );
      await pool.query(`UPDATE organisations SET kc_group_id = 'kc-group-1' WHERE id = $1`, [def]);

      await upgrade(pool);

      expect(await orgId(pool, 'default')).toBeUndefined();
      expect(await orgId(pool, 'acme')).toBe(acme);
      // The group id survives in the audit log for the API to delete the group.
      const audit = await pool.query<{ target_org_id: string; group_id: string | null }>(
        `SELECT target_org_id, details ->> 'kc_group_id' AS group_id
           FROM iam_audit WHERE event = 'default_org_removed'`,
      );
      expect(audit.rows).toEqual([{ target_org_id: def, group_id: 'kc-group-1' }]);
      const grants = await one<{ n: string }>(
        pool,
        'SELECT count(*)::text AS n FROM user_role WHERE org_id = $1',
        [def],
      );
      expect(grants.n).toBe('0');
      const consent = await one<{ org_id: string | null; subject_id: string }>(
        pool,
        `SELECT org_id, subject_id FROM consent_record WHERE subject_type = 'organisation'`,
      );
      expect(consent).toEqual({ org_id: null, subject_id: def });
      const batches = await one<{ n: string }>(
        pool,
        'SELECT count(*)::text AS n FROM onboarding WHERE user_id = $1 AND org_id = $2',
        [coord, acme],
      );
      expect(batches.n).toBe('1');
      // The root's owner owns the root, so the owner-release trigger keeps it.
      const ownerAfter = await one<{ n: string }>(
        pool,
        'SELECT count(*)::text AS n FROM users WHERE id = $1',
        [ownerBefore.org_owner],
      );
      expect(ownerAfter.n).toBe('1');
    },
    TIMEOUT_MS,
  );

  it(
    'refuses while a coordinator of any status is in the Default org, and changes nothing',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      await seedCoordinator(pool, 'old@test.local', def!, 'inactive');

      const err = await upgrade(pool).then(
        () => null,
        (e: unknown) => e,
      );

      expect(err).not.toBeNull();
      const text = messages(err);
      expect(text).toContain('Default organisation is still in use');
      expect(text).toContain('users.org_id=1');
      expect(text).not.toContain('old@test.local');
      expect(await orgId(pool, 'default')).toBe(def);
      const audit = await one<{ n: string }>(
        pool,
        `SELECT count(*)::text AS n FROM iam_audit WHERE event = 'default_org_removed'`,
      );
      expect(audit.n).toBe('0');
      const recorded = await one<{ n: string }>(
        pool,
        'SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations',
      );
      expect(Number(recorded.n)).toBe(LAST_BEFORE_IDX + 1);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses while history rows remain in the Default org after their coordinator moved',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      const acme = await seedOrg(pool, 'acme');
      const coord = await seedCoordinator(pool, 'moved@test.local', def!);
      await seedBatch(pool, coord);
      await pool.query('UPDATE users SET org_id = $1 WHERE id = $2', [acme, coord]);

      const text = messages(
        await upgrade(pool).then(
          () => null,
          (e: unknown) => e,
        ),
      );

      expect(text).toContain('onboarding.org_id=1');
      expect(text).not.toContain('users.org_id');
      expect(await orgId(pool, 'default')).toBe(def);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses while an active coordinator is in the Default org',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      await seedCoordinator(pool, 'live@test.local', def!);

      const text = messages(await refusal(pool));

      expect(text).toContain('users.org_id=1');
      expect(text).not.toContain('live@test.local');
      expect(await orgId(pool, 'default')).toBe(def);
    },
    TIMEOUT_MS,
  );

  it(
    'refuses while a child org sits under the Default org',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      await pool.query(
        `INSERT INTO organisations (slug, name, org_type, parent_id, org_owner, status, profile,
                                    created_by, updated_by)
         SELECT 'child', 'child', 'aggregator', $1, r.org_owner, 'active', '{}'::jsonb, 'test', 'test'
           FROM organisations r WHERE r.org_type = 'network_facilitator'`,
        [def],
      );

      const text = messages(await refusal(pool));

      expect(text).toContain('organisations.parent_id=1');
      expect(text).not.toContain('users.org_id');
      expect(await orgId(pool, 'default')).toBe(def);
      expect(await orgId(pool, 'child')).toBeDefined();
    },
    TIMEOUT_MS,
  );

  it(
    'hands the removed org group to the boot recorder once',
    async () => {
      const pool = await scratch(beforeFolder);
      const def = await orgId(pool, 'default');
      await pool.query(`UPDATE organisations SET kc_group_id = 'kc-group-2' WHERE id = $1`, [def]);
      await upgrade(pool);

      const url = dbs.find((d) => d.pool === pool)!.url;
      _setDbClients(null, null);
      getPool({ url });
      try {
        await expect(dbRootIdpRecorder.pendingDefaultGroup()).resolves.toBe('kc-group-2');
        await dbRootIdpRecorder.markDefaultGroupRemoved('kc-group-2');
        await expect(dbRootIdpRecorder.pendingDefaultGroup()).resolves.toBeNull();
      } finally {
        await closeDb();
      }
      const marker = await pool.query<{ group_id: string | null }>(
        `SELECT details ->> 'kc_group_id' AS group_id
           FROM iam_audit WHERE event = 'default_org_group_removed'`,
      );
      expect(marker.rows).toEqual([{ group_id: 'kc-group-2' }]);
    },
    TIMEOUT_MS,
  );

  it(
    'does nothing when the Default org is already gone',
    async () => {
      const pool = await scratch(beforeFolder);
      await pool.query(`DELETE FROM organisations WHERE slug = 'default'`);

      await upgrade(pool);

      const n = await one<{ n: string }>(
        pool,
        'SELECT count(*)::text AS n FROM drizzle.__drizzle_migrations',
      );
      expect(Number(n.n)).toBe(journalLength);
    },
    TIMEOUT_MS,
  );
});
