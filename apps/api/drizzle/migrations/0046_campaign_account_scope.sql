-- Migration 0046: campaign jobs belong to an account (`user_id`) and the audit log names `organisations.id`; needs downtime, no rollback of the dropped column.

SELECT set_config('aggregator_dpg.prev_lock_timeout', current_setting('lock_timeout'), true),
       set_config('aggregator_dpg.prev_statement_timeout', current_setting('statement_timeout'), true);
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:0046_campaign_account_scope'));

DO $$
DECLARE
  v_owner text;
BEGIN
  SELECT pg_get_userbyid(c.relowner) INTO v_owner
    FROM pg_class c
   WHERE c.oid = to_regclass('public.campaign_job');
  IF v_owner IS DISTINCT FROM current_user THEN
    IF pg_has_role(current_user, v_owner, 'MEMBER') THEN
      EXECUTE format('SET LOCAL ROLE %I', v_owner);
    ELSE
      RAISE EXCEPTION '0046: run as the owner of "campaign_job" (%), not as %', v_owner, current_user;
    END IF;
  END IF;
END $$;

LOCK TABLE campaign_job, campaign_pii_audit IN ACCESS EXCLUSIVE MODE;

-- The new key is per account. Where one account repeated a key, the oldest job keeps it.
UPDATE campaign_job j
   SET idempotency_key = NULL
 WHERE j.idempotency_key IS NOT NULL
   AND EXISTS (SELECT 1 FROM campaign_job o
                WHERE o.user_id = j.user_id
                  AND o.idempotency_key = j.idempotency_key
                  AND (o.created_at, o.id) < (j.created_at, j.id));

DROP INDEX IF EXISTS campaign_job_idempotency_key_unique;
DROP INDEX IF EXISTS campaign_job_org_status_idx;
ALTER TABLE campaign_job DROP COLUMN IF EXISTS signalstack_org_id;
CREATE UNIQUE INDEX campaign_job_idempotency_key_unique
  ON campaign_job (user_id, idempotency_key) WHERE idempotency_key IS NOT NULL;
CREATE INDEX IF NOT EXISTS campaign_job_user_status_idx
  ON campaign_job (user_id, status, created_at);

ALTER TABLE campaign_pii_audit ADD COLUMN IF NOT EXISTS actor_org_id uuid;
UPDATE campaign_pii_audit a
   SET actor_org_id = COALESCE(
         (SELECT j.org_id FROM campaign_job j WHERE j.id = a.correlation_id),
         (SELECT u.org_id FROM users u
           WHERE u.signalstack_org_id = a.actor_signalstack_org_id
           ORDER BY u.created_at LIMIT 1))
 WHERE a.actor_signalstack_org_id IS NOT NULL AND a.actor_org_id IS NULL;
DROP INDEX IF EXISTS campaign_pii_audit_org_created_idx;
CREATE INDEX campaign_pii_audit_org_created_idx ON campaign_pii_audit (actor_org_id, created_at);

RESET ROLE;
SELECT set_config('lock_timeout', current_setting('aggregator_dpg.prev_lock_timeout'), true),
       set_config('statement_timeout', current_setting('aggregator_dpg.prev_statement_timeout'), true);
