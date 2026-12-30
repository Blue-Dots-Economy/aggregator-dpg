/**
 * Column and index tests for the `verification_configs` table definition.
 *
 * @module @aggregator-dpg/db-schema
 */
import { describe, it, expect } from 'vitest';
import { PgDialect, getTableConfig } from 'drizzle-orm/pg-core';
import { verificationConfigs } from '../schema.js';

const cfg = getTableConfig(verificationConfigs);
const dialect = new PgDialect();

/** SQL column name of an index entry that is a plain column. */
function colName(entry: unknown): string | undefined {
  if (typeof entry !== 'object' || entry === null || !('name' in entry)) return undefined;
  return typeof entry.name === 'string' ? entry.name : undefined;
}

function indexNamed(name: string) {
  const found = cfg.indexes.find((i) => i.config.name === name);
  if (!found) throw new Error(`index ${name} is not declared`);
  return found.config;
}

describe('verification_configs schema', () => {
  it('declares the table and its snake_case columns', () => {
    expect(cfg.name).toBe('verification_configs');
    expect(cfg.columns.map((c) => c.name).sort()).toEqual(
      [
        'attributes',
        'attributes_hash',
        'config_type',
        'created_at',
        'created_by',
        'description',
        'id',
        'name',
        'profile_type',
        'retired_at',
        'retired_by',
        'schema_version',
        'settings',
        'status',
        'updated_at',
        'updated_by',
        'version',
      ].sort(),
    );
  });

  it('uses a generated uuid primary key', () => {
    expect(verificationConfigs.id.primary).toBe(true);
    expect(verificationConfigs.id.getSQLType()).toBe('uuid');
    expect(verificationConfigs.id.hasDefault).toBe(true);
  });

  it('requires every column except description and the retire columns', () => {
    const nullable = cfg.columns.filter((c) => !c.notNull).map((c) => c.name);
    expect(nullable.sort()).toEqual(['description', 'retired_at', 'retired_by']);
  });

  it('defaults status to active, version to 1 and settings to an empty object', () => {
    expect(verificationConfigs.status.default).toBe('active');
    expect(verificationConfigs.version.default).toBe(1);
    expect(verificationConfigs.version.getSQLType()).toBe('integer');
    expect(verificationConfigs.settings.hasDefault).toBe(true);
    expect(verificationConfigs.createdAt.hasDefault).toBe(true);
    expect(verificationConfigs.updatedAt.hasDefault).toBe(true);
  });

  it('has no default for the content and audit columns', () => {
    for (const col of [
      verificationConfigs.configType,
      verificationConfigs.profileType,
      verificationConfigs.schemaVersion,
      verificationConfigs.name,
      verificationConfigs.attributes,
      verificationConfigs.attributesHash,
      verificationConfigs.createdBy,
      verificationConfigs.updatedBy,
    ]) {
      expect(col.hasDefault).toBe(false);
    }
  });

  it('stores attributes and settings as jsonb and timestamps with a time zone', () => {
    expect(verificationConfigs.attributes.getSQLType()).toBe('jsonb');
    expect(verificationConfigs.settings.getSQLType()).toBe('jsonb');
    for (const col of [
      verificationConfigs.createdAt,
      verificationConfigs.updatedAt,
      verificationConfigs.retiredAt,
    ]) {
      expect(col.getSQLType()).toBe('timestamp with time zone');
    }
  });

  it('indexes profile type, config type and status for lookups', () => {
    const idx = indexNamed('verification_configs_profile_type_idx');
    expect(idx.unique).toBe(false);
    expect(idx.columns.map(colName)).toEqual(['profile_type', 'config_type', 'status']);
    expect(idx.where).toBeUndefined();
  });

  it('allows one active config per type, profile type and schema version', () => {
    const idx = indexNamed('verification_configs_active_scope_uq');
    expect(idx.unique).toBe(true);
    expect(idx.columns.map(colName)).toEqual(['config_type', 'profile_type', 'schema_version']);
    expect(idx.where && dialect.sqlToQuery(idx.where).sql).toBe("status = 'active'");
  });

  it('allows one active config per type and content hash', () => {
    const idx = indexNamed('verification_configs_active_hash_uq');
    expect(idx.unique).toBe(true);
    expect(idx.columns.map(colName)).toEqual(['config_type', 'attributes_hash']);
    expect(idx.where && dialect.sqlToQuery(idx.where).sql).toBe("status = 'active'");
  });

  it('declares exactly these three indexes', () => {
    expect(cfg.indexes.map((i) => i.config.name).sort()).toEqual([
      'verification_configs_active_hash_uq',
      'verification_configs_active_scope_uq',
      'verification_configs_profile_type_idx',
    ]);
  });
});
