/**
 * Integration test for the Postgres verification config store and migration
 * 0047 against a live Postgres at the head schema (`@aggregator-dpg/api`):
 * the store contract, the table's checks, defaults and indexes, and paging
 * over rows whose creation times differ by less than a millisecond.
 *
 * Skipped unless `INTEGRATION_DATABASE_URL` is set; the URL is only used to
 * CREATE / DROP a scratch database (`vcconfig_<random>`), so its role needs
 * CREATEDB.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { _setDbClients, closeDb, getPool } from '../../../db/client.js';
import { MIGRATIONS_DIR } from '../../../db/__tests__/migration-folder.js';
import { PG_CHECK_VIOLATION, PG_UNIQUE_VIOLATION, errorField } from '../../../db/pg-error.js';
import { PostgresVerificationConfigStore } from '../postgres.js';
import { contractInput, verificationConfigStoreContract } from './contract.js';

const adminUrl = process.env.INTEGRATION_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;

const TIMEOUT_MS = 120_000;
const ADMIN = '00000000-0000-4000-8000-00000000ad01';
/** One more than the table allows in `attributes` (200). */
const TOO_MANY_ATTRIBUTES = 201;

const INSERT = `INSERT INTO verification_configs
  (config_type, profile_type, schema_version, name, attributes, attributes_hash, created_by, updated_by)
  VALUES ($1, $2, $3, 'n', $4::jsonb, $5, 'u', 'u')`;

suite('verification config store (Postgres)', () => {
  let admin: pg.Client;
  let pool: pg.Pool;
  let dbName = '';
  const store = new PostgresVerificationConfigStore();

  /** SQLSTATE of the error a statement fails with, or `ok`. */
  async function sqlstateOf(text: string, params: unknown[]): Promise<string> {
    try {
      await pool.query(text, params);
      return 'ok';
    } catch (e) {
      return errorField(e, 'code') ?? 'unknown';
    }
  }

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    dbName = `vcconfig_${randomBytes(4).toString('hex')}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl ?? '');
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({
      connectionString: url.toString(),
      max: 4,
      options: '-c aggregator_dpg.network=blue_dot',
    });
    pool.on('error', () => undefined);
    await migrate(drizzle(pool), { migrationsFolder: MIGRATIONS_DIR });
    _setDbClients(null, null);
    getPool({ url: url.toString() }).on('error', () => undefined);
  }, TIMEOUT_MS);

  afterAll(async () => {
    await closeDb().catch(() => undefined);
    await pool?.end().catch(() => undefined);
    if (dbName) await admin?.query(`DROP DATABASE IF EXISTS ${dbName} WITH (FORCE)`);
    await admin?.end();
  });

  beforeEach(async () => {
    await pool.query('TRUNCATE verification_configs');
  });

  verificationConfigStoreContract('Postgres', async () => store);

  describe('table (migration 0047)', () => {
    it('fills id, status, version, settings and the timestamps by default', async () => {
      await pool.query(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h1']);
      const { rows } = await pool.query(
        `SELECT id, status, version, settings, description, retired_at, retired_by,
                created_at = updated_at AS same_time
           FROM verification_configs`,
      );
      expect(rows).toEqual([
        {
          id: expect.stringMatching(/^[0-9a-f-]{36}$/),
          status: 'active',
          version: 1,
          settings: {},
          description: null,
          retired_at: null,
          retired_by: null,
          same_time: true,
        },
      ]);
    });

    it('refuses an unknown config type and an unknown status', async () => {
      expect(await sqlstateOf(INSERT, ['other', 'seeker', 'profile_1.0', '[]', 'h1'])).toBe(
        PG_CHECK_VIOLATION,
      );
      await pool.query(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h1']);
      expect(await sqlstateOf(`UPDATE verification_configs SET status = 'paused'`, [])).toBe(
        PG_CHECK_VIOLATION,
      );
    });

    it('refuses attributes that are not an array or hold more than 200 entries', async () => {
      const entries = (n: number) =>
        JSON.stringify(Array.from({ length: n }, (_, i) => ({ key: `k${i}`, required: i === 0 })));
      for (const bad of ['{}', '"text"', 'null', entries(TOO_MANY_ATTRIBUTES)]) {
        expect(await sqlstateOf(INSERT, ['vc', 'seeker', 'profile_1.0', bad, 'h1'])).toBe(
          PG_CHECK_VIOLATION,
        );
      }
      expect(
        await sqlstateOf(INSERT, [
          'vc',
          'seeker',
          'profile_1.0',
          entries(TOO_MANY_ATTRIBUTES - 1),
          'h1',
        ]),
      ).toBe('ok');
    });

    it('keeps one active row per scope and per hash, and ignores retired rows', async () => {
      await pool.query(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h1']);
      expect(await sqlstateOf(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h2'])).toBe(
        PG_UNIQUE_VIOLATION,
      );
      expect(await sqlstateOf(INSERT, ['vc', 'provider', 'profile_1.0', '[]', 'h1'])).toBe(
        PG_UNIQUE_VIOLATION,
      );
      await pool.query(`UPDATE verification_configs SET status = 'retired'`);
      expect(await sqlstateOf(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h1'])).toBe('ok');
    });

    it('has the three named indexes and a comment on the table and every column', async () => {
      const indexes = await pool.query<{ indexname: string }>(
        `SELECT indexname FROM pg_indexes WHERE tablename = 'verification_configs' ORDER BY 1`,
      );
      expect(indexes.rows.map((r) => r.indexname)).toEqual([
        'verification_configs_active_hash_uq',
        'verification_configs_active_scope_uq',
        'verification_configs_pkey',
        'verification_configs_profile_type_idx',
      ]);
      const uncommented = await pool.query(
        `SELECT a.attname FROM pg_attribute a
          WHERE a.attrelid = 'verification_configs'::regclass AND a.attnum > 0
            AND NOT a.attisdropped AND col_description(a.attrelid, a.attnum) IS NULL`,
      );
      expect(uncommented.rows).toEqual([]);
      const table = await pool.query<{ comment: string | null }>(
        `SELECT obj_description('verification_configs'::regclass) AS comment`,
      );
      expect(table.rows[0]?.comment).toEqual(expect.any(String));
    });

    it('can be applied again without an error or a change', async () => {
      const file = path.join(MIGRATIONS_DIR, '0047_verification_configs.sql');
      const client = await pool.connect();
      try {
        await client.query('BEGIN');
        await client.query(await readFile(file, 'utf8'));
        await client.query('COMMIT');
      } finally {
        client.release();
      }
      expect(await sqlstateOf(INSERT, ['vc', 'seeker', 'profile_1.0', '[]', 'h1'])).toBe('ok');
    });
  });

  describe('paging', () => {
    it('returns every row once when creation times differ by microseconds', async () => {
      const total = 5;
      for (let n = 0; n < total; n++) {
        await pool.query(
          `INSERT INTO verification_configs
             (config_type, profile_type, schema_version, name, attributes, attributes_hash,
              created_by, updated_by, created_at)
           VALUES ('vc', 'seeker', $1, 'n', '[]'::jsonb, $1, 'u', 'u',
                   timestamptz '2026-01-01 00:00:00.123+00' + ($2 * interval '1 microsecond'))`,
          [`profile_${n}.0`, n * 100],
        );
      }
      const seen: string[] = [];
      let cursor: string | undefined;
      do {
        const page = await store.list({ status: 'all', limit: 2, cursor });
        if (!page.ok) throw new Error(page.error.code);
        seen.push(...page.value.items.map((c) => c.id));
        cursor = page.value.nextCursor ?? undefined;
      } while (cursor !== undefined);

      expect(seen).toHaveLength(total);
      expect(new Set(seen).size).toBe(total);
      expect(seen).toEqual([...seen].sort().reverse());
    });
  });

  describe('create', () => {
    it('stores the creation time the database sets', async () => {
      const created = await store.create(contractInput(), ADMIN);
      if (!created.ok) throw new Error(created.error.code);
      const { rows } = await pool.query<{ created_by: string; fresh: boolean }>(
        `SELECT created_by, created_at > now() - interval '1 minute' AS fresh
           FROM verification_configs WHERE id = $1`,
        [created.value.id],
      );
      expect(rows).toEqual([{ created_by: ADMIN, fresh: true }]);
    });
  });
});
