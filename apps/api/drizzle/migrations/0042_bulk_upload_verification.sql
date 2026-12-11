-- Migration 0042: bulk-upload verification confirmation and counters; additive, boot-safe, rollback drops the four columns.

SELECT set_config('aggregator_dpg.prev_lock_timeout', current_setting('lock_timeout'), true),
       set_config('aggregator_dpg.prev_statement_timeout', current_setting('statement_timeout'), true);
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:0042_bulk_upload_verification'));

DO $$
DECLARE
  v_owner text;
BEGIN
  SELECT pg_get_userbyid(c.relowner) INTO v_owner
    FROM pg_class c
   WHERE c.oid = to_regclass('public.bulk_uploads');
  IF v_owner IS DISTINCT FROM current_user THEN
    IF pg_has_role(current_user, v_owner, 'MEMBER') THEN
      EXECUTE format('SET LOCAL ROLE %I', v_owner);
    ELSE
      RAISE EXCEPTION '0042: run as the owner of "bulk_uploads" (%), not as %', v_owner, current_user;
    END IF;
  END IF;
END $$;

ALTER TABLE bulk_uploads ADD COLUMN IF NOT EXISTS verification_confirmed boolean;
ALTER TABLE bulk_uploads ADD COLUMN IF NOT EXISTS verified integer NOT NULL DEFAULT 0;
ALTER TABLE bulk_uploads ADD COLUMN IF NOT EXISTS not_verified_missing_fields integer NOT NULL DEFAULT 0;
ALTER TABLE bulk_uploads ADD COLUMN IF NOT EXISTS verification_not_recorded integer NOT NULL DEFAULT 0;

RESET ROLE;
SELECT set_config('lock_timeout', current_setting('aggregator_dpg.prev_lock_timeout'), true),
       set_config('statement_timeout', current_setting('aggregator_dpg.prev_statement_timeout'), true);
