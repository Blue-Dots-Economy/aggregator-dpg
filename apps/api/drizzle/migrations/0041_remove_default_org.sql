-- Migration 0041: remove the Default organisation (`slug = 'default'`).
-- * Refuses, and changes nothing, while any row still references the Default
--   org through a foreign key that blocks a delete (RESTRICT / NO ACTION):
--   coordinators of any status, their history rows (onboarding, bulk uploads,
--   registration links, link submissions, campaign jobs) and child orgs. The
--   referencing tables are read from the catalog, so a later tenant table is
--   covered. The error lists counts per table, never row data.
-- * Otherwise deletes the org. Role grants, invites and its known-as row go by
--   cascade; consent rows keep their audit key and lose the `org_id` link
--   (SET NULL). The owner-release trigger keeps the owner's admin account when
--   it owns another org (the network admin owns the root). An `iam_audit` row
--   `default_org_removed` keeps the org's Keycloak group id; the API deletes
--   that group at boot and records `default_org_group_removed`.
-- * No Default org (already removed): nothing to do. A fresh install creates it
--   in 0028 and removes it here, in the same run.
-- Existing instances empty the Default org before deploying (move or delete
-- its coordinators; adhoc-scripts `coordinator-org-move`).
-- Rollback: an image rollback needs the Default org back; restore from the
-- pre-deploy snapshot.

SELECT set_config('aggregator_dpg.prev_lock_timeout', current_setting('lock_timeout'), true),
       set_config('aggregator_dpg.prev_statement_timeout', current_setting('statement_timeout'), true);
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:0041_remove_default_org'));

DO $$
DECLARE
  v_default uuid;
  v_ref record;
  v_n bigint;
  v_in_use text := '';
BEGIN
  SELECT id INTO v_default
    FROM organisations
   WHERE slug = 'default' AND org_type = 'aggregator'
   FOR UPDATE;
  IF v_default IS NULL THEN
    RETURN;
  END IF;

  FOR v_ref IN
    SELECT c.conrelid::regclass AS tbl, a.attname AS col
      FROM pg_constraint c
      JOIN pg_attribute a ON a.attrelid = c.conrelid AND a.attnum = c.conkey[1]
     WHERE c.contype = 'f'
       AND c.confrelid = 'public.organisations'::regclass
       AND c.confdeltype IN ('a', 'r')
       AND array_length(c.conkey, 1) = 1
     ORDER BY c.conrelid::regclass::text, a.attname
  LOOP
    EXECUTE format('SELECT count(*) FROM %s WHERE %I = $1', v_ref.tbl, v_ref.col)
       INTO v_n USING v_default;
    IF v_n > 0 THEN
      v_in_use := v_in_use || format(' %s.%s=%s', v_ref.tbl, v_ref.col, v_n);
    END IF;
  END LOOP;

  IF v_in_use <> '' THEN
    RAISE EXCEPTION '0041: the Default organisation is still in use and cannot be removed:%', v_in_use
      USING HINT = 'Move or delete its coordinators and their work first (adhoc-scripts coordinator-org-move), then deploy again.';
  END IF;

  -- The org's Keycloak group id lives only on this row: keep it in the audit
  -- log so the API deletes the group at its next boot.
  INSERT INTO iam_audit (event, target_org_id, details)
  SELECT 'default_org_removed', id, jsonb_build_object('kc_group_id', kc_group_id)
    FROM organisations WHERE id = v_default;

  DELETE FROM organisations WHERE id = v_default;
  RAISE NOTICE '0041: Default organisation removed';
END $$;

SELECT set_config('lock_timeout', current_setting('aggregator_dpg.prev_lock_timeout'), true),
       set_config('statement_timeout', current_setting('aggregator_dpg.prev_statement_timeout'), true);
