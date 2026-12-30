/**
 * Postgres verification config store, in `@aggregator-dpg/api`.
 *
 * Reads and writes the `verification_configs` table. The two partial unique
 * indexes of the table decide whether a create or an update conflicts with
 * another active config, so two writes that run together cannot both succeed.
 * Update and retire lock the row, check the version and write in one
 * transaction.
 *
 * Log entries carry the config id and scope only, never the config content.
 */

import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import { verificationConfigs, type VerificationConfigRow } from '../../db/schema.js';
import { getDb } from '../../db/client.js';
import { PG_UNIQUE_VIOLATION, pgConstraint, pgErrorCode } from '../../db/pg-error.js';
import { logger } from '../../logger.js';
import { toError } from '@aggregator-dpg/shared-primitives/errors';
import {
  VerificationConfigStoreBase,
  type CreateVerificationConfigInput,
  type UpdateVerificationConfigPatch,
  type VerificationConfig,
  type VerificationConfigFilter,
  type VerificationConfigPage,
  type VerificationConfigStoreError,
  type VerificationConfigStoreErrorCode,
  type VerificationConfigStoreResult,
  type VerificationConfigType,
} from './interface.js';
import { isUuid } from './ids.js';
import { decodeCursor, encodeCursor, pageSizeOf } from './paging.js';
import { applyPatch, patchIsValid } from './patch.js';

/** Unique index: one active config per type, profile type and schema version. */
const ACTIVE_SCOPE_INDEX = 'verification_configs_active_scope_uq';

/** Unique index: one active config per type and content hash. */
const ACTIVE_HASH_INDEX = 'verification_configs_active_hash_uq';

/** Messages for the refusals the store decides itself. They hold no config content. */
const REFUSAL_MESSAGES = {
  VERIFICATION_CONFIG_NOT_FOUND: 'no config has this id',
  VERIFICATION_CONFIG_EXISTS: 'an active config exists for this scope',
  VERIFICATION_CONFIG_DUPLICATE: 'an active config has the same content',
  VERIFICATION_CONFIG_RETIRED: 'a retired config cannot be changed',
  VERSION_MISMATCH: 'the config changed since it was read',
  INVALID_CURSOR: 'the cursor is not valid',
  INVALID_PATCH: 'attributes and attributesHash go together',
} as const satisfies Partial<Record<VerificationConfigStoreErrorCode, string>>;

type RefusalCode = keyof typeof REFUSAL_MESSAGES;

/** What a write transaction decided: the row to return, or the refusal. */
type WriteOutcome =
  | { written: boolean; row: VerificationConfigRow }
  | { written: false; row: null; refusal: RefusalCode };

/** Creation time at millisecond precision, the precision a cursor holds. */
const createdAtMs = sql`date_trunc('milliseconds', ${verificationConfigs.createdAt})`;

/** The database clock, so every timestamp of the table comes from one clock. */
const dbNow = sql`now()`;

/** Postgres implementation of {@link VerificationConfigStoreBase}. */
export class PostgresVerificationConfigStore extends VerificationConfigStoreBase {
  async list(
    filter: VerificationConfigFilter,
  ): Promise<VerificationConfigStoreResult<VerificationConfigPage>> {
    const op = 'verificationConfigStore.list';
    const after = filter.cursor === undefined ? null : decodeCursor(filter.cursor);
    if (filter.cursor !== undefined && after === null) return refuse(op, 'INVALID_CURSOR');
    const limit = pageSizeOf(filter.limit);
    try {
      const conds: SQL[] = [];
      if (filter.configType !== undefined) {
        conds.push(eq(verificationConfigs.configType, filter.configType));
      }
      if (filter.profileType !== undefined) {
        conds.push(eq(verificationConfigs.profileType, filter.profileType));
      }
      if (filter.schemaVersion !== undefined) {
        conds.push(eq(verificationConfigs.schemaVersion, filter.schemaVersion));
      }
      if (filter.status !== 'all') conds.push(eq(verificationConfigs.status, filter.status));
      if (after !== null) {
        conds.push(
          sql`(${createdAtMs}, ${verificationConfigs.id}) < (${after.createdAt.toISOString()}::timestamptz, ${after.id}::uuid)`,
        );
      }
      // One row more than the page shows whether another page follows.
      const rows = await getDb()
        .select()
        .from(verificationConfigs)
        .where(and(...conds) ?? sql`true`)
        .orderBy(sql`${createdAtMs} desc`, desc(verificationConfigs.id))
        .limit(limit + 1);
      const items = rows.slice(0, limit).map(toDomain);
      const last = items.at(-1);
      return {
        ok: true,
        value: {
          items,
          nextCursor:
            rows.length > limit && last
              ? encodeCursor({ createdAt: last.createdAt, id: last.id })
              : null,
        },
      };
    } catch (e) {
      return mapDbError(op, e);
    }
  }

  async create(
    input: CreateVerificationConfigInput,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const op = 'verificationConfigStore.create';
    const start = Date.now();
    const scope = {
      config_type: input.configType,
      profile_type: input.profileType,
      schema_version: input.schemaVersion,
    };
    try {
      const [row] = await getDb()
        .insert(verificationConfigs)
        .values({
          configType: input.configType,
          profileType: input.profileType,
          schemaVersion: input.schemaVersion,
          name: input.name,
          description: input.description,
          attributes: input.attributes,
          attributesHash: input.attributesHash,
          settings: input.settings,
          createdBy: actorUserId,
          updatedBy: actorUserId,
        })
        .returning();
      if (!row) return mapDbError(op, new Error('insert returned no row'));
      logger.info({
        operation: op,
        status: 'success',
        config_id: row.id,
        ...scope,
        latency_ms: Date.now() - start,
      });
      return { ok: true, value: toDomain(row) };
    } catch (e) {
      const failed = mapDbError(op, e, scope);
      if (failed.error.code !== 'VERIFICATION_CONFIG_DUPLICATE') return failed;
      // The database reports one violated index. When the scope is taken as well, EXISTS is the answer.
      const scopeTaken = await this.scopeHasActive(input);
      return scopeTaken ? errorResult('VERIFICATION_CONFIG_EXISTS') : failed;
    }
  }

  async read(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    return this.readRow('verificationConfigStore.read', id);
  }

  async readFresh(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    return this.readRow('verificationConfigStore.readFresh', id);
  }

  /** Selects one config row by id; `op` names the calling method in the log. */
  private async readRow(
    op: string,
    id: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    if (!isUuid(id)) return { ok: true, value: null };
    try {
      const [row] = await getDb()
        .select()
        .from(verificationConfigs)
        .where(eq(verificationConfigs.id, id))
        .limit(1);
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (e) {
      return mapDbError(op, e, { config_id: id });
    }
  }

  async update(
    id: string,
    patch: UpdateVerificationConfigPatch,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const op = 'verificationConfigStore.update';
    const start = Date.now();
    if (!patchIsValid(patch)) return refuse(op, 'INVALID_PATCH', id);
    if (!isUuid(id)) return refuse(op, 'VERIFICATION_CONFIG_NOT_FOUND');
    try {
      const outcome = await getDb().transaction(async (tx): Promise<WriteOutcome> => {
        // The row lock makes a second writer wait and then see the new version.
        const [current] = await tx
          .select()
          .from(verificationConfigs)
          .where(eq(verificationConfigs.id, id))
          .for('update');
        if (!current) return refusal('VERIFICATION_CONFIG_NOT_FOUND');
        if (current.version !== expectedVersion) return refusal('VERSION_MISMATCH');
        if (current.status === 'retired') return refusal('VERIFICATION_CONFIG_RETIRED');
        const { changed, next } = applyPatch(toDomain(current), patch);
        if (!changed) return { written: false, row: current };
        const [row] = await tx
          .update(verificationConfigs)
          .set({
            ...next,
            version: current.version + 1,
            updatedAt: dbNow,
            updatedBy: actorUserId,
          })
          .where(eq(verificationConfigs.id, id))
          .returning();
        return row ? { written: true, row } : refusal('VERIFICATION_CONFIG_NOT_FOUND');
      });
      return finishWrite(op, outcome, id, start);
    } catch (e) {
      return mapDbError(op, e, { config_id: id });
    }
  }

  async retire(
    id: string,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const op = 'verificationConfigStore.retire';
    const start = Date.now();
    if (!isUuid(id)) return refuse(op, 'VERIFICATION_CONFIG_NOT_FOUND');
    try {
      const outcome = await getDb().transaction(async (tx): Promise<WriteOutcome> => {
        const [current] = await tx
          .select()
          .from(verificationConfigs)
          .where(eq(verificationConfigs.id, id))
          .for('update');
        if (!current) return refusal('VERIFICATION_CONFIG_NOT_FOUND');
        if (current.status === 'retired') return { written: false, row: current };
        if (current.version !== expectedVersion) return refusal('VERSION_MISMATCH');
        const [row] = await tx
          .update(verificationConfigs)
          .set({
            status: 'retired',
            version: current.version + 1,
            updatedAt: dbNow,
            updatedBy: actorUserId,
            retiredAt: dbNow,
            retiredBy: actorUserId,
          })
          .where(eq(verificationConfigs.id, id))
          .returning();
        return row ? { written: true, row } : refusal('VERIFICATION_CONFIG_NOT_FOUND');
      });
      return finishWrite(op, outcome, id, start);
    } catch (e) {
      return mapDbError(op, e, { config_id: id });
    }
  }

  async findActive(
    configType: VerificationConfigType,
    profileType: string,
    schemaVersion: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    try {
      const [row] = await this.selectActive(configType, profileType, schemaVersion);
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (e) {
      return mapDbError('verificationConfigStore.findActive', e, {
        config_type: configType,
        profile_type: profileType,
        schema_version: schemaVersion,
      });
    }
  }

  /** Query for the active row of one type and scope. */
  private selectActive(
    configType: VerificationConfigType,
    profileType: string,
    schemaVersion: string,
  ) {
    return getDb()
      .select()
      .from(verificationConfigs)
      .where(
        and(
          eq(verificationConfigs.configType, configType),
          eq(verificationConfigs.profileType, profileType),
          eq(verificationConfigs.schemaVersion, schemaVersion),
          eq(verificationConfigs.status, 'active'),
        ),
      )
      .limit(1);
  }

  /**
   * Whether the scope of `input` has an active config.
   *
   * Used after a create hit the hash index. A failed lookup counts as "no",
   * so the create still reports the conflict the database named.
   */
  private async scopeHasActive(input: CreateVerificationConfigInput): Promise<boolean> {
    try {
      const rows = await this.selectActive(
        input.configType,
        input.profileType,
        input.schemaVersion,
      );
      return rows.length > 0;
    } catch (e) {
      mapDbError('verificationConfigStore.create.scopeCheck', e);
      return false;
    }
  }
}

function toDomain(row: VerificationConfigRow): VerificationConfig {
  return {
    id: row.id,
    configType: row.configType,
    profileType: row.profileType,
    schemaVersion: row.schemaVersion,
    name: row.name,
    description: row.description,
    attributes: row.attributes,
    attributesHash: row.attributesHash,
    settings: row.settings,
    status: row.status,
    version: row.version,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
    updatedBy: row.updatedBy,
    retiredAt: row.retiredAt,
    retiredBy: row.retiredBy,
  };
}

function refusal(code: RefusalCode): WriteOutcome {
  return { written: false, row: null, refusal: code };
}

function errorResult(code: RefusalCode): { ok: false; error: VerificationConfigStoreError } {
  return { ok: false, error: { code, message: REFUSAL_MESSAGES[code] } };
}

/** Logs and returns a refusal the store decided without a database error. */
function refuse(
  op: string,
  code: RefusalCode,
  configId?: string,
): { ok: false; error: VerificationConfigStoreError } {
  logger.warn({ operation: op, status: 'failure', error: code, config_id: configId });
  return errorResult(code);
}

/** Turns the outcome of an update or retire transaction into the result, and logs it. */
function finishWrite(
  op: string,
  outcome: WriteOutcome,
  id: string,
  start: number,
): VerificationConfigStoreResult<VerificationConfig> {
  if (outcome.row === null) return refuse(op, outcome.refusal, id);
  logger.info({
    operation: op,
    status: outcome.written ? 'success' : 'skipped',
    config_id: id,
    config_type: outcome.row.configType,
    profile_type: outcome.row.profileType,
    schema_version: outcome.row.schemaVersion,
    version: outcome.row.version,
    latency_ms: Date.now() - start,
  });
  return { ok: true, value: toDomain(outcome.row) };
}

/**
 * Maps a database failure to a store error and logs it.
 *
 * Logs the SQLSTATE and constraint name only. The driver message holds the
 * query parameters, so it is neither logged nor returned.
 *
 * @param op - Operation name for the log entry.
 * @param e - The thrown error.
 * @param context - Ids and scope to add to the log entry.
 * @returns The failure result.
 */
function mapDbError(
  op: string,
  e: unknown,
  context: Record<string, string> = {},
): { ok: false; error: VerificationConfigStoreError } {
  const sqlstate = pgErrorCode(e);
  const constraint = pgConstraint(e) ?? '';
  const error = classifyDbError(e, sqlstate, constraint);
  logger.warn({
    operation: op,
    status: 'failure',
    error: error.code,
    sqlstate,
    constraint: constraint || undefined,
    ...context,
  });
  return { ok: false, error };
}

function classifyDbError(
  e: unknown,
  sqlstate: string | undefined,
  constraint: string,
): VerificationConfigStoreError {
  // Only a unique violation maps to a conflict, so another error that names an index is not misreported.
  if (sqlstate === PG_UNIQUE_VIOLATION) {
    if (constraint === ACTIVE_SCOPE_INDEX) return errorResult('VERIFICATION_CONFIG_EXISTS').error;
    if (constraint === ACTIVE_HASH_INDEX) return errorResult('VERIFICATION_CONFIG_DUPLICATE').error;
  }
  return {
    code: 'DB_UNAVAILABLE',
    message: sqlstate ? `database error ${sqlstate}` : toError(e).name,
  };
}
