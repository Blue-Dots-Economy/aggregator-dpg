/**
 * Unit tests for the Postgres verification config store (`@aggregator-dpg/api`).
 *
 * The Drizzle client is replaced by a stub that records each query-builder
 * chain and resolves it with what the test supplies. The tests cover the
 * store's own logic: the values it writes, the conditions it queries with,
 * the order of its checks and how it maps database errors. The SQL itself
 * runs in `postgres.integration.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import { PostgresVerificationConfigStore } from '../postgres.js';
import { encodeCursor } from '../paging.js';
import { buildVerificationConfig } from '../testing.js';
import { _setDbClients } from '../../../db/client.js';
import { logger } from '../../../logger.js';
import {
  DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
  type VerificationConfig,
  type VerificationConfigStoreResult,
} from '../interface.js';
import { contractInput } from './contract.js';

const ADMIN = '00000000-0000-4000-8000-00000000ad01';
const ID = '00000000-0000-4000-8000-0000000000c1';
const SCOPE_UQ = 'verification_configs_active_scope_uq';
const HASH_UQ = 'verification_configs_active_hash_uq';
/** Text that must never reach a result or a log line. */
const DRIVER_TEXT = 'Failed query: insert ... params: Seeker credential,secret-hash';

interface ChainCall {
  method: string;
  args: unknown[];
}
type Chain = ChainCall[];

const dialect = new PgDialect();

/** Kind of statement a recorded chain is. */
function kindOf(chain: Chain): string {
  const first = chain[0]?.method ?? '';
  return first === 'select' && chain.some((c) => c.method === 'for') ? 'selectForUpdate' : first;
}

function argOf(chain: Chain, method: string): unknown {
  return chain.find((c) => c.method === method)?.args[0];
}

/** SQL text and parameters of the chain's `where`. */
function whereOf(chain: Chain): { sql: string; params: unknown[] } {
  return dialect.sqlToQuery(argOf(chain, 'where') as SQL);
}

/** SQL text of one field of a `set` argument that holds a SQL expression. */
function sqlTextOf(set: unknown, field: string): string {
  return dialect.sqlToQuery((set as Record<string, SQL>)[field] as SQL).sql;
}

/**
 * Installs a stub Drizzle client.
 *
 * @param resolve - Returns the rows of a chain, or throws like the driver.
 * @returns Every chain that was awaited, in order.
 */
function useDb(resolve: (chain: Chain, kind: string) => unknown): Chain[] {
  const awaited: Chain[] = [];
  function build(chain: Chain): unknown {
    return new Proxy(
      {},
      {
        get(_target, prop: string | symbol) {
          if (prop === 'transaction') {
            return (fn: (tx: unknown) => Promise<unknown>) => fn(build([]));
          }
          if (prop === 'then') {
            return (onOk: (v: unknown) => unknown, onErr?: (e: unknown) => unknown) => {
              awaited.push(chain);
              return new Promise((res) => res(resolve(chain, kindOf(chain)))).then(onOk, onErr);
            };
          }
          return (...args: unknown[]) => build([...chain, { method: String(prop), args }]);
        },
      },
    );
  }
  _setDbClients(null, build([]) as never);
  return awaited;
}

/** A driver error as Drizzle throws it: the pg error is the `cause`. */
function pgError(code: string, constraint?: string): Error {
  const driver = Object.assign(new Error('driver detail with parameters'), { code, constraint });
  return new Error(DRIVER_TEXT, { cause: driver });
}

/** The table row for a domain config; the Drizzle field names are the same. */
const rowOf = (overrides: Partial<VerificationConfig> = {}): VerificationConfig =>
  buildVerificationConfig({ id: ID, ...overrides });

function codeOf(r: VerificationConfigStoreResult<unknown>): string {
  return r.ok ? 'ok' : r.error.code;
}

function messageOf(r: VerificationConfigStoreResult<unknown>): string {
  return r.ok ? '' : r.error.message;
}

describe('PostgresVerificationConfigStore', () => {
  const store = new PostgresVerificationConfigStore();
  let warn: ReturnType<typeof vi.spyOn>;
  let info: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    warn = vi.spyOn(logger, 'warn').mockImplementation(() => undefined);
    info = vi.spyOn(logger, 'info').mockImplementation(() => undefined);
  });

  afterEach(() => {
    _setDbClients(null, null);
    vi.restoreAllMocks();
  });

  /** Fails when any log call carries config content or driver text. */
  function expectNoContentLogged(): void {
    const logged = JSON.stringify([...warn.mock.calls, ...info.mock.calls]);
    for (const secret of ['Seeker credential', 'credential_provider', 'driver detail', 'params:']) {
      expect(logged).not.toContain(secret);
    }
  }

  describe('create', () => {
    it('inserts the content and the actor, and returns the stored row', async () => {
      const stored = rowOf();
      const chains = useDb(() => [stored]);
      const input = contractInput();

      const r = await store.create(input, ADMIN);

      expect(r).toEqual({ ok: true, value: stored });
      expect(chains).toHaveLength(1);
      expect(argOf(chains[0] ?? [], 'values')).toEqual({
        ...input,
        createdBy: ADMIN,
        updatedBy: ADMIN,
      });
      expect(info).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigStore.create',
          status: 'success',
          config_id: ID,
        }),
      );
      expectNoContentLogged();
    });

    it('maps a scope index violation to EXISTS', async () => {
      useDb(() => {
        throw pgError('23505', SCOPE_UQ);
      });
      const r = await store.create(contractInput(), ADMIN);
      expect(codeOf(r)).toBe('VERIFICATION_CONFIG_EXISTS');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigStore.create',
          status: 'failure',
          error: 'VERIFICATION_CONFIG_EXISTS',
          sqlstate: '23505',
          constraint: SCOPE_UQ,
        }),
      );
      expectNoContentLogged();
    });

    it('maps a hash index violation to DUPLICATE when the scope is free', async () => {
      const chains = useDb((_chain, kind) => {
        if (kind === 'insert') throw pgError('23505', HASH_UQ);
        return [];
      });
      const r = await store.create(contractInput(), ADMIN);
      expect(codeOf(r)).toBe('VERIFICATION_CONFIG_DUPLICATE');
      expect(chains.map(kindOf)).toEqual(['insert', 'select']);
    });

    it('reports EXISTS for a hash index violation when the scope also has an active config', async () => {
      useDb((_chain, kind) => {
        if (kind === 'insert') throw pgError('23505', HASH_UQ);
        return [rowOf()];
      });
      expect(codeOf(await store.create(contractInput(), ADMIN))).toBe('VERIFICATION_CONFIG_EXISTS');
    });

    it('keeps DUPLICATE when the scope lookup after a hash violation fails', async () => {
      useDb((_chain, kind) => {
        throw kind === 'insert' ? pgError('23505', HASH_UQ) : pgError('08006');
      });
      expect(codeOf(await store.create(contractInput(), ADMIN))).toBe(
        'VERIFICATION_CONFIG_DUPLICATE',
      );
    });

    it('maps any other database error to DB_UNAVAILABLE without driver text', async () => {
      useDb(() => {
        throw pgError('08006');
      });
      const r = await store.create(contractInput(), ADMIN);
      expect(codeOf(r)).toBe('DB_UNAVAILABLE');
      expect(messageOf(r)).toBe('database error 08006');
      expectNoContentLogged();
    });

    it('does not treat a unique violation on another constraint as a duplicate', async () => {
      useDb(() => {
        throw pgError('23505', 'some_other_unique');
      });
      expect(codeOf(await store.create(contractInput(), ADMIN))).toBe('DB_UNAVAILABLE');
    });

    it('does not treat a check violation that names the index as a duplicate', async () => {
      useDb(() => {
        throw pgError('23514', SCOPE_UQ);
      });
      expect(codeOf(await store.create(contractInput(), ADMIN))).toBe('DB_UNAVAILABLE');
    });

    it('maps an error without a SQLSTATE, and an insert that returns no row', async () => {
      useDb(() => {
        throw new TypeError(DRIVER_TEXT);
      });
      const thrown = await store.create(contractInput(), ADMIN);
      expect(codeOf(thrown)).toBe('DB_UNAVAILABLE');
      expect(messageOf(thrown)).toBe('TypeError');

      useDb(() => []);
      expect(codeOf(await store.create(contractInput(), ADMIN))).toBe('DB_UNAVAILABLE');
    });
  });

  describe('read', () => {
    it('returns the row with this id', async () => {
      const stored = rowOf({ status: 'retired', version: 3 });
      const chains = useDb(() => [stored]);
      expect(await store.read(ID)).toEqual({ ok: true, value: stored });
      expect(whereOf(chains[0] ?? []).params).toEqual([ID]);
    });

    it('returns null when no row matches', async () => {
      useDb(() => []);
      expect(await store.read(ID)).toEqual({ ok: true, value: null });
    });

    it('returns null for an id that is not a uuid, without a query', async () => {
      const chains = useDb(() => [rowOf()]);
      expect(await store.read('1; drop table')).toEqual({ ok: true, value: null });
      expect(chains).toHaveLength(0);
    });

    it('maps a database error to DB_UNAVAILABLE', async () => {
      useDb(() => {
        throw pgError('57P01');
      });
      const r = await store.read(ID);
      expect(codeOf(r)).toBe('DB_UNAVAILABLE');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({ operation: 'verificationConfigStore.read', status: 'failure' }),
      );
    });
  });

  describe('readFresh', () => {
    it('returns the row with this id', async () => {
      const stored = rowOf({ status: 'retired', version: 3 });
      const chains = useDb(() => [stored]);
      expect(await store.readFresh(ID)).toEqual({ ok: true, value: stored });
      expect(whereOf(chains[0] ?? []).params).toEqual([ID]);
    });

    it('returns null when no row matches, and for an id that is not a uuid', async () => {
      const chains = useDb(() => []);
      expect(await store.readFresh(ID)).toEqual({ ok: true, value: null });
      expect(await store.readFresh('1; drop table')).toEqual({ ok: true, value: null });
      expect(chains).toHaveLength(1);
    });

    it('maps a database error to DB_UNAVAILABLE and logs its own name', async () => {
      useDb(() => {
        throw pgError('57P01');
      });
      expect(codeOf(await store.readFresh(ID))).toBe('DB_UNAVAILABLE');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          operation: 'verificationConfigStore.readFresh',
          status: 'failure',
        }),
      );
    });
  });

  describe('update', () => {
    it('locks the row, writes the new content with version + 1 and returns the row', async () => {
      const current = rowOf({ version: 4 });
      const written = rowOf({ version: 5, name: 'Renamed', updatedBy: ADMIN });
      const chains = useDb((_chain, kind) => (kind === 'update' ? [written] : [current]));

      const r = await store.update(ID, { name: 'Renamed', description: null }, 4, ADMIN);

      expect(r).toEqual({ ok: true, value: written });
      expect(chains.map(kindOf)).toEqual(['selectForUpdate', 'update']);
      expect(argOf(chains[0] ?? [], 'for')).toBe('update');
      expect(argOf(chains[1] ?? [], 'set')).toEqual({
        name: 'Renamed',
        description: null,
        attributes: current.attributes,
        attributesHash: current.attributesHash,
        settings: current.settings,
        version: 5,
        updatedAt: expect.anything(),
        updatedBy: ADMIN,
      });
      expect(sqlTextOf(argOf(chains[1] ?? [], 'set'), 'updatedAt')).toBe('now()');
      expect(whereOf(chains[1] ?? []).params).toEqual([ID]);
      expectNoContentLogged();
    });

    it('answers NOT_FOUND when the row is missing, and for an id that is not a uuid', async () => {
      const chains = useDb(() => []);
      expect(codeOf(await store.update(ID, { name: 'x' }, 1, ADMIN))).toBe(
        'VERIFICATION_CONFIG_NOT_FOUND',
      );
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);

      chains.length = 0;
      expect(codeOf(await store.update('nope', { name: 'x' }, 1, ADMIN))).toBe(
        'VERIFICATION_CONFIG_NOT_FOUND',
      );
      expect(chains).toHaveLength(0);
    });

    it('answers VERSION_MISMATCH without writing', async () => {
      const chains = useDb(() => [rowOf({ version: 2 })]);
      expect(codeOf(await store.update(ID, { name: 'x' }, 1, ADMIN))).toBe('VERSION_MISMATCH');
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);
    });

    it('reports VERSION_MISMATCH before RETIRED', async () => {
      useDb(() => [rowOf({ status: 'retired', version: 2 })]);
      expect(codeOf(await store.update(ID, { name: 'x' }, 1, ADMIN))).toBe('VERSION_MISMATCH');
    });

    it('answers RETIRED for a retired row at the expected version, without writing', async () => {
      const chains = useDb(() => [rowOf({ status: 'retired', version: 2 })]);
      expect(codeOf(await store.update(ID, { name: 'x' }, 2, ADMIN))).toBe(
        'VERIFICATION_CONFIG_RETIRED',
      );
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);
    });

    it('returns the row unchanged, without writing, when the patch changes nothing', async () => {
      const current = rowOf();
      const chains = useDb(() => [current]);
      expect(await store.update(ID, { name: current.name }, 1, ADMIN)).toEqual({
        ok: true,
        value: current,
      });
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);
    });

    it('refuses a patch with attributes and no hash, without a query', async () => {
      const chains = useDb(() => [rowOf()]);
      const r = await store.update(ID, { attributes: [{ key: 'a', required: true }] }, 1, ADMIN);
      expect(codeOf(r)).toBe('INVALID_PATCH');
      expect(chains).toHaveLength(0);
    });

    it('maps a hash index violation on the write to DUPLICATE', async () => {
      useDb((_chain, kind) => {
        if (kind === 'update') throw pgError('23505', HASH_UQ);
        return [rowOf()];
      });
      const r = await store.update(
        ID,
        { attributes: [{ key: 'a', required: true }], attributesHash: 'taken' },
        1,
        ADMIN,
      );
      expect(codeOf(r)).toBe('VERIFICATION_CONFIG_DUPLICATE');
      expectNoContentLogged();
    });

    it('maps a database error to DB_UNAVAILABLE', async () => {
      useDb(() => {
        throw pgError('40P01');
      });
      expect(codeOf(await store.update(ID, { name: 'x' }, 1, ADMIN))).toBe('DB_UNAVAILABLE');
    });
  });

  describe('retire', () => {
    it('locks the row and writes the retired state with version + 1', async () => {
      const current = rowOf({ version: 2 });
      const written = rowOf({ version: 3, status: 'retired', retiredBy: ADMIN });
      const chains = useDb((_chain, kind) => (kind === 'update' ? [written] : [current]));

      expect(await store.retire(ID, 2, ADMIN)).toEqual({ ok: true, value: written });

      expect(chains.map(kindOf)).toEqual(['selectForUpdate', 'update']);
      const set = argOf(chains[1] ?? [], 'set') as Record<string, unknown>;
      expect(set).toEqual({
        status: 'retired',
        version: 3,
        updatedAt: expect.anything(),
        updatedBy: ADMIN,
        retiredAt: expect.anything(),
        retiredBy: ADMIN,
      });
      expect(sqlTextOf(set, 'updatedAt')).toBe('now()');
      expect(sqlTextOf(set, 'retiredAt')).toBe('now()');
    });

    it('returns an already retired row unchanged, whatever version is expected', async () => {
      const retired = rowOf({ status: 'retired', version: 2 });
      const chains = useDb(() => [retired]);
      expect(await store.retire(ID, 99, ADMIN)).toEqual({ ok: true, value: retired });
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);
    });

    it('answers VERSION_MISMATCH for an active row at another version', async () => {
      const chains = useDb(() => [rowOf({ version: 2 })]);
      expect(codeOf(await store.retire(ID, 1, ADMIN))).toBe('VERSION_MISMATCH');
      expect(chains.map(kindOf)).toEqual(['selectForUpdate']);
    });

    it('answers NOT_FOUND when the row is missing, and for an id that is not a uuid', async () => {
      const chains = useDb(() => []);
      expect(codeOf(await store.retire(ID, 1, ADMIN))).toBe('VERIFICATION_CONFIG_NOT_FOUND');
      chains.length = 0;
      expect(codeOf(await store.retire('nope', 1, ADMIN))).toBe('VERIFICATION_CONFIG_NOT_FOUND');
      expect(chains).toHaveLength(0);
    });

    it('maps a database error to DB_UNAVAILABLE', async () => {
      useDb(() => {
        throw pgError('08006');
      });
      expect(codeOf(await store.retire(ID, 1, ADMIN))).toBe('DB_UNAVAILABLE');
    });
  });

  describe('findActive', () => {
    it('queries the active row of the type and scope', async () => {
      const stored = rowOf();
      const chains = useDb(() => [stored]);
      expect(await store.findActive('vc', 'seeker', 'profile_1.0')).toEqual({
        ok: true,
        value: stored,
      });
      const where = whereOf(chains[0] ?? []);
      expect(where.params).toEqual(['vc', 'seeker', 'profile_1.0', 'active']);
    });

    it('returns null when there is no active row', async () => {
      useDb(() => []);
      expect(await store.findActive('vc', 'seeker', 'profile_9.0')).toEqual({
        ok: true,
        value: null,
      });
    });

    it('maps a database error to DB_UNAVAILABLE', async () => {
      useDb(() => {
        throw pgError('08006');
      });
      expect(codeOf(await store.findActive('vc', 'seeker', 'profile_1.0'))).toBe('DB_UNAVAILABLE');
    });
  });

  describe('list', () => {
    const rows = [1, 2, 3].map((n) =>
      rowOf({
        id: `00000000-0000-4000-8000-00000000000${n}`,
        createdAt: new Date(`2026-01-0${4 - n}T00:00:00.000Z`),
      }),
    );

    it('asks for one row more than the page and returns a cursor when it gets it', async () => {
      const chains = useDb(() => rows);
      const r = await store.list({ status: 'all', limit: 2 });
      expect(argOf(chains[0] ?? [], 'limit')).toBe(3);
      expect(r).toEqual({
        ok: true,
        value: {
          items: rows.slice(0, 2),
          nextCursor: encodeCursor({
            createdAt: new Date('2026-01-02T00:00:00.000Z'),
            id: rows[1]?.id ?? '',
          }),
        },
      });
    });

    it('returns no cursor on the last page', async () => {
      useDb(() => rows);
      const r = await store.list({ status: 'all', limit: 3 });
      expect(r.ok && r.value.nextCursor).toBeNull();
      expect(r.ok && r.value.items).toHaveLength(3);
    });

    it('filters only by the fields that are set', async () => {
      const chains = useDb(() => []);
      await store.list({ status: 'all', limit: 5 });
      expect(whereOf(chains[0] ?? []).params).toEqual([]);

      await store.list({
        configType: 'vc',
        profileType: 'seeker',
        schemaVersion: 'profile_1.0',
        status: 'retired',
        limit: 5,
      });
      const where = whereOf(chains[1] ?? []);
      expect(where.params).toEqual(['vc', 'seeker', 'profile_1.0', 'retired']);
      expect(where.sql).toContain('"config_type" = $1');
      expect(where.sql).toContain('"status" = $4');
    });

    it('continues after the cursor position, at millisecond precision', async () => {
      const chains = useDb(() => []);
      const createdAt = new Date('2026-01-02T03:04:05.678Z');
      await store.list({
        status: 'active',
        limit: 5,
        cursor: encodeCursor({ createdAt, id: ID }),
      });
      const where = whereOf(chains[0] ?? []);
      expect(where.params).toEqual(['active', createdAt.toISOString(), ID]);
      expect(where.sql).toContain("date_trunc('milliseconds'");
      expect(where.sql).toContain('<');
    });

    it('applies the default and the maximum page size', async () => {
      const chains = useDb(() => []);
      await store.list({ status: 'all', limit: 0 });
      await store.list({ status: 'all', limit: MAX_VERIFICATION_CONFIG_PAGE_SIZE * 2 });
      expect(chains.map((c) => argOf(c, 'limit'))).toEqual([
        DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE + 1,
        MAX_VERIFICATION_CONFIG_PAGE_SIZE + 1,
      ]);
    });

    it('refuses an invalid cursor without a query', async () => {
      const chains = useDb(() => rows);
      expect(codeOf(await store.list({ status: 'all', limit: 5, cursor: 'zzz' }))).toBe(
        'INVALID_CURSOR',
      );
      expect(chains).toHaveLength(0);
    });

    it('maps a database error to DB_UNAVAILABLE', async () => {
      useDb(() => {
        throw pgError('08006');
      });
      const r = await store.list({ status: 'all', limit: 5 });
      expect(codeOf(r)).toBe('DB_UNAVAILABLE');
      expectNoContentLogged();
    });
  });
});
