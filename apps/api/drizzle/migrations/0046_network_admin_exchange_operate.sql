-- Migration 0046: adds permission `exchange.operate`, held by the built-in role `network_admin`; idempotent.

SELECT set_config('aggregator_dpg.prev_lock_timeout', current_setting('lock_timeout'), true),
       set_config('aggregator_dpg.prev_statement_timeout', current_setting('statement_timeout'), true);
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:0046_network_admin_exchange_operate'));

DO $$
DECLARE
  v_owner text;
BEGIN
  SELECT pg_get_userbyid(c.relowner) INTO v_owner
    FROM pg_class c
   WHERE c.oid = to_regclass('public.permission');
  IF v_owner IS DISTINCT FROM current_user THEN
    IF pg_has_role(current_user, v_owner, 'MEMBER') THEN
      EXECUTE format('SET LOCAL ROLE %I', v_owner);
    ELSE
      RAISE EXCEPTION '0046: run as the owner of "permission" (%), not as %', v_owner, current_user;
    END IF;
  END IF;
END $$;

INSERT INTO permission (key, resource, action, description, sensitive) VALUES
  ('exchange.operate', 'exchange', 'operate', 'Connect to other exchanges; approve, reject, suspend and remove exchange handshakes', false)
ON CONFLICT (key) DO UPDATE
  SET resource = EXCLUDED.resource, action = EXCLUDED.action,
      description = EXCLUDED.description, sensitive = EXCLUDED.sensitive,
      deprecated = false;

INSERT INTO role_permission (role_key, permission_key) VALUES
  ('network_admin', 'exchange.operate')
ON CONFLICT (role_key, permission_key) DO NOTHING;

RESET ROLE;
SELECT set_config('lock_timeout', current_setting('aggregator_dpg.prev_lock_timeout'), true),
       set_config('statement_timeout', current_setting('aggregator_dpg.prev_statement_timeout'), true);
