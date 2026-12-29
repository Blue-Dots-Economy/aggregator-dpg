/**
 * Integration test for migration 0046 (`campaign_account_scope`): a database at
 * 0045 with campaign jobs and audit rows is upgraded, and the account-scoped
 * key, the dropped column and the audit log's organisation are checked.
 *
 * Skipped unless `INTEGRATION_DATABASE_URL` is set; its role needs CREATEDB.
 *
 * @module @aggregator-dpg/api
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomBytes, randomUUID } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { linkContact } from '../contact-writes.js';
import * as schema from '../schema.js';
import { MIGRATIONS_DIR, migrationsUpTo } from './migration-folder.js';

const adminUrl = process.env.INTEGRATION_DATABASE_URL;
const suite = adminUrl ? describe : describe.skip;
/** 0045 `org_onboarder_drop_verify`: the state before this migration. */
const LAST_BEFORE_IDX = 45;
const TIMEOUT_MS = 120_000;

suite('campaign_account_scope (migration 0046) — integration', () => {
  let admin: pg.Client;
  let pool: pg.Pool;
  let tmpDir: string;
  let dbName: string;
  let orgId: string;
  let userId: string;
  let olderJob: string;
  let newerJob: string;

  /** Inserts one row and returns its id. */
  const insertId = async (sql: string, params: unknown[]): Promise<string> => {
    const r = await pool.query<{ id: string }>(sql, params);
    const id = r.rows[0]?.id;
    if (!id) throw new Error('insert returned no id');
    return id;
  };

  const seedJob = (signalsOrg: string, createdAt: string) =>
    insertId(
      `INSERT INTO campaign_job (user_id, signalstack_org_id, channel, idempotency_key, requested_by, created_at)
       VALUES ($1, $2, 'export', 'same-key', 'u@x.example', $3) RETURNING id`,
      [userId, signalsOrg, createdAt],
    );

  const seedAudit = (correlationId: string, signalsOrg: string | null) =>
    insertId(
      `INSERT INTO campaign_pii_audit (correlation_id, event, channel, actor_signalstack_org_id)
       VALUES ($1, 'requested', 'export', $2) RETURNING id`,
      [correlationId, signalsOrg],
    );

  const auditOrg = async (id: string) =>
    (
      await pool.query<{ actor_org_id: string | null }>(
        'SELECT actor_org_id FROM campaign_pii_audit WHERE id = $1',
        [id],
      )
    ).rows[0]?.actor_org_id;

  const audits = {} as Record<'job' | 'pruned' | 'unknown' | 'dump', string>;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: adminUrl });
    await admin.connect();
    dbName = `cas_${randomBytes(6).toString('hex')}`;
    await admin.query(`CREATE DATABASE ${dbName}`);
    const url = new URL(adminUrl ?? '');
    url.pathname = `/${dbName}`;
    pool = new pg.Pool({ connectionString: url.toString() });
    tmpDir = await mkdtemp(path.join(os.tmpdir(), 'cas-'));
    const db = drizzle(pool, { schema });
    await migrate(db, { migrationsFolder: await migrationsUpTo(tmpDir, LAST_BEFORE_IDX) });

    orgId = await insertId(
      `INSERT INTO organisations (slug, name, org_type, parent_id, status, org_owner)
       SELECT 'cas-team', 'Team', 'aggregator', r.id, 'active', r.org_owner
         FROM organisations r WHERE r.org_type = 'network_facilitator' RETURNING id`,
      [],
    );
    const contactId = await linkContact(db, {
      name: 'Test',
      phone: '+910000012345',
      email: 'cas@x.example',
    });
    userId = await insertId(
      `INSERT INTO users (user_type, signalstack_org_slug, signalstack_org_name, signalstack_org_id,
                          contact_id, org_id, created_by, updated_by)
       VALUES ('coordinator', 'cas', 'Cas', 'org_old', $1, $2, 'it', 'it') RETURNING id`,
      [contactId, orgId],
    );
    olderJob = await seedJob('org_old', '2026-01-01T00:00:00Z');
    newerJob = await seedJob('org_older_still', '2026-01-02T00:00:00Z');
    audits.job = await seedAudit(newerJob, 'org_older_still');
    audits.pruned = await seedAudit(randomUUID(), 'org_old');
    audits.unknown = await seedAudit(randomUUID(), 'org_gone');
    audits.dump = await seedAudit(randomUUID(), null);

    await migrate(db, { migrationsFolder: MIGRATIONS_DIR });
  }, TIMEOUT_MS);

  afterAll(async () => {
    await pool?.end();
    if (dbName) await admin.query(`DROP DATABASE IF EXISTS ${dbName}`);
    await admin?.end();
    if (tmpDir) await rm(tmpDir, { recursive: true, force: true });
  });

  it('keeps every job, and a repeated key only on the oldest', async () => {
    const r = await pool.query(
      'SELECT id, idempotency_key, org_id FROM campaign_job ORDER BY created_at',
    );
    expect(r.rows).toEqual([
      { id: olderJob, idempotency_key: 'same-key', org_id: orgId },
      { id: newerJob, idempotency_key: null, org_id: orgId },
    ]);
  });

  it('refuses a second job with the same account and key', async () => {
    await expect(
      pool.query(
        `INSERT INTO campaign_job (user_id, channel, idempotency_key, requested_by)
         VALUES ($1, 'export', 'same-key', 'u@x.example')`,
        [userId],
      ),
    ).rejects.toMatchObject({ code: '23505' });
  });

  it('names the organisation from the job, else from the account', async () => {
    expect(await auditOrg(audits.job)).toBe(orgId);
    expect(await auditOrg(audits.pruned)).toBe(orgId);
  });

  it('leaves the organisation empty for an unknown id and for a dump', async () => {
    expect(await auditOrg(audits.unknown)).toBeNull();
    expect(await auditOrg(audits.dump)).toBeNull();
    const kept = await pool.query(
      'SELECT 1 FROM campaign_pii_audit WHERE actor_signalstack_org_id = $1',
      ['org_gone'],
    );
    expect(kept.rowCount).toBe(1);
  });
});
