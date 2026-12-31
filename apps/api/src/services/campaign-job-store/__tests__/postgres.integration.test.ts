/**
 * Integration test for {@link PostgresCampaignJobStore} — runs the shared
 * conformance suite against a live Postgres (the same contract the in-memory
 * store passes).
 *
 * Skipped unless `INTEGRATION_DATABASE_URL` is set, so `pnpm -w test` (which
 * force-sets a credential-free placeholder `DATABASE_URL`) leaves it green.
 * Run it against a migrated aggregator DB with:
 *
 *   INTEGRATION_DATABASE_URL=postgres://aggregator:...@127.0.0.1:5433/aggregator \
 *     pnpm --filter @aggregator-dpg/api exec vitest run \
 *     src/services/campaign-job-store/__tests__/postgres.integration.test.ts
 *
 * @module @aggregator-dpg/api
 */
import { afterAll, beforeAll, describe } from 'vitest';
import { randomUUID } from 'node:crypto';
import { inArray, sql } from 'drizzle-orm';
import { getDb, getPool, closeDb, _setDbClients } from '../../../db/client.js';
import { users, campaignJob } from '../../../db/schema.js';
import { PostgresCampaignJobStore } from '../postgres.js';
import { linkContact } from '../../../db/contact-writes.js';
import { runStoreConformance } from './conformance.js';

// The vitest config force-sets a placeholder DATABASE_URL, so the real
// connection string is read from a separate, non-overridden env var.
const realUrl = process.env.INTEGRATION_DATABASE_URL;
const suite = realUrl ? describe : describe.skip;

/** Accounts the suite may use; every test takes its own. */
const ACCOUNT_COUNT = 60;
let userIds: string[] = [];
let nextAccount = 0;
let teamOrgId = '';

suite('PostgresCampaignJobStore (integration)', () => {
  beforeAll(async () => {
    // Rebind the shared Drizzle client to the real DB (getPool caches on the
    // real url; getDb() then builds its client against it).
    _setDbClients(null, null);
    getPool({ url: realUrl! });

    const suffix = randomUUID().slice(0, 8);
    const team = await getDb().execute<{ id: string }>(
      sql`INSERT INTO organisations (slug, name, org_type, parent_id, status, org_owner, profile,
                                     created_by, updated_by)
          SELECT ${`cjs-team-${suffix}`}, 'Campaign Job Store Team', 'aggregator', r.id, 'active',
                 r.org_owner, '{}'::jsonb, 'integration-test', 'integration-test'
            FROM organisations r WHERE r.org_type = 'network_facilitator'
          RETURNING id`,
    );
    teamOrgId = team.rows[0]!.id;
    const base = parseInt(suffix.slice(0, 5), 16) % 900;
    const rows = await getDb().transaction(async (tx) => {
      const values: (typeof users.$inferInsert)[] = [];
      for (let i = 0; i < ACCOUNT_COUNT; i++) {
        const contactId = await linkContact(tx, {
          name: 'Test',
          phone: `+9100000${String(base * 100 + i).padStart(5, '0')}`,
          email: `cjs-${suffix}-${i}@x.example`,
        });
        values.push({
          userType: 'coordinator',
          signalstackOrgSlug: `cjs-test-${suffix}-${i}`,
          signalstackOrgName: 'Campaign Job Store Test',
          contactId,
          orgId: teamOrgId,
          createdBy: 'integration-test',
          updatedBy: 'integration-test',
        });
      }
      return tx.insert(users).values(values).returning({ id: users.id });
    });
    userIds = rows.map((r) => r.id);
  });

  afterAll(async () => {
    // campaign_job_item cascades on the job delete; then remove the test aggregator.
    await getDb().delete(campaignJob).where(inArray(campaignJob.userId, userIds));
    await getDb().delete(users).where(inArray(users.id, userIds));
    await getDb().execute(sql`DELETE FROM organisations WHERE id = ${teamOrgId}`);
    await closeDb();
  });

  runStoreConformance(() => new PostgresCampaignJobStore(), {
    nextUserId: () => {
      const id = userIds[nextAccount++];
      if (!id) throw new Error(`raise ACCOUNT_COUNT: the suite uses more than ${ACCOUNT_COUNT}`);
      return id;
    },
  });
});
