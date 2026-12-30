-- Migration 0047: table `verification_configs`.
-- * One row per verification config: the attributes of a profile type and
--   schema version that a credential (`config_type = 'vc'`) holds, each with
--   a required flag. `attributes` is the list in display order:
--   `[{"key", "required"}, ...]`.
-- * The API checks the content on every write. The table checks the allowed
--   `config_type` and `status` values, and that `attributes` is an array of
--   at most 200 entries.
-- * Among active rows, one per (`config_type`, `profile_type`,
--   `schema_version`) and one per (`config_type`, `attributes_hash`). A
--   retired row stays and frees both.
-- Additive and idempotent; boot-safe while older pods keep serving. Rollback
-- drops the table.

SELECT set_config('aggregator_dpg.prev_lock_timeout', current_setting('lock_timeout'), true),
       set_config('aggregator_dpg.prev_statement_timeout', current_setting('statement_timeout'), true);
SET LOCAL lock_timeout = '5s';
SET LOCAL statement_timeout = '60s';
SELECT pg_advisory_xact_lock(hashtext('aggregator-dpg:0047_verification_configs'));

-- Run as the owner of the existing tables, so the new table has the same owner.
DO $$
DECLARE
  v_owner text;
BEGIN
  SELECT pg_get_userbyid(c.relowner) INTO v_owner
    FROM pg_class c
   WHERE c.oid = to_regclass('public.organisations');
  IF v_owner IS DISTINCT FROM current_user THEN
    IF pg_has_role(current_user, v_owner, 'MEMBER') THEN
      EXECUTE format('SET LOCAL ROLE %I', v_owner);
    ELSE
      RAISE EXCEPTION '0047: run as the owner of "organisations" (%), not as %', v_owner, current_user;
    END IF;
  END IF;
END $$;

CREATE TABLE IF NOT EXISTS verification_configs (
  id               uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  config_type      text NOT NULL,
  profile_type     text NOT NULL,
  schema_version   text NOT NULL,
  name             text NOT NULL,
  description      text,
  attributes       jsonb NOT NULL,
  attributes_hash  text NOT NULL,
  settings         jsonb NOT NULL DEFAULT '{}'::jsonb,
  status           text NOT NULL DEFAULT 'active',
  version          integer NOT NULL DEFAULT 1,
  created_at       timestamptz NOT NULL DEFAULT now(),
  updated_at       timestamptz NOT NULL DEFAULT now(),
  created_by       text NOT NULL,
  updated_by       text NOT NULL,
  retired_at       timestamptz,
  retired_by       text,
  CONSTRAINT verification_configs_config_type_chk CHECK (config_type IN ('vc')),
  CONSTRAINT verification_configs_status_chk CHECK (status IN ('active', 'retired')),
  -- 200 is MAX_CONFIG_ATTRIBUTES in the API. CASE keeps jsonb_array_length off a non-array.
  CONSTRAINT verification_configs_attributes_chk CHECK (
    CASE WHEN jsonb_typeof(attributes) = 'array'
         THEN jsonb_array_length(attributes) <= 200
         ELSE false
    END
  )
);

CREATE INDEX IF NOT EXISTS verification_configs_profile_type_idx
  ON verification_configs (profile_type, config_type, status);
CREATE UNIQUE INDEX IF NOT EXISTS verification_configs_active_scope_uq
  ON verification_configs (config_type, profile_type, schema_version) WHERE status = 'active';
CREATE UNIQUE INDEX IF NOT EXISTS verification_configs_active_hash_uq
  ON verification_configs (config_type, attributes_hash) WHERE status = 'active';

COMMENT ON TABLE verification_configs IS 'Verification configs: which attributes of a profile type and schema version a config of a given type uses.';
COMMENT ON COLUMN verification_configs.id IS 'Record id. Never changes.';
COMMENT ON COLUMN verification_configs.config_type IS 'Type of config. vc: the attributes that go into a credential.';
COMMENT ON COLUMN verification_configs.profile_type IS 'Profile type id from network.json, for example seeker.';
COMMENT ON COLUMN verification_configs.schema_version IS 'Item schema version of the profile type, for example profile_1.0.';
COMMENT ON COLUMN verification_configs.name IS 'Name shown in the console.';
COMMENT ON COLUMN verification_configs.description IS 'Optional description shown in the console.';
COMMENT ON COLUMN verification_configs.attributes IS 'Attributes in display order: [{"key", "required"}, ...].';
COMMENT ON COLUMN verification_configs.attributes_hash IS 'SHA-256 hex of the config type, profile type, schema version and the attributes sorted by key.';
COMMENT ON COLUMN verification_configs.settings IS 'Values that belong to one config type.';
COMMENT ON COLUMN verification_configs.status IS 'active or retired. A retired config is kept and no longer used.';
COMMENT ON COLUMN verification_configs.version IS 'Goes up by one on every change. Served as the ETag.';
COMMENT ON COLUMN verification_configs.created_at IS 'When the config was created.';
COMMENT ON COLUMN verification_configs.updated_at IS 'When the config was last changed.';
COMMENT ON COLUMN verification_configs.created_by IS 'User id of the admin who created the config.';
COMMENT ON COLUMN verification_configs.updated_by IS 'User id of the admin who last changed the config.';
COMMENT ON COLUMN verification_configs.retired_at IS 'When the config was retired; NULL while active.';
COMMENT ON COLUMN verification_configs.retired_by IS 'User id of the admin who retired the config; NULL while active.';

-- Leave the transaction as the role that started it (drizzle writes its
-- metadata right after this file).
RESET ROLE;
SELECT set_config('lock_timeout', current_setting('aggregator_dpg.prev_lock_timeout'), true),
       set_config('statement_timeout', current_setting('aggregator_dpg.prev_statement_timeout'), true);
