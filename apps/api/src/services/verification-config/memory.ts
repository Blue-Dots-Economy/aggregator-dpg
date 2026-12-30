/**
 * In-memory verification config store for unit tests, in `@aggregator-dpg/api`.
 *
 * Behaves like the Postgres store: one active config per type and scope, one
 * active config per type and content hash, version checks on update and
 * retire, and the same list order and cursor. Other modules use
 * `VerificationConfigStoreFake` from `./testing.js`.
 */

import { randomUUID } from 'node:crypto';
import {
  VerificationConfigStoreBase,
  type CreateVerificationConfigInput,
  type UpdateVerificationConfigPatch,
  type VerificationConfig,
  type VerificationConfigFilter,
  type VerificationConfigPage,
  type VerificationConfigStoreErrorCode,
  type VerificationConfigStoreResult,
  type VerificationConfigType,
} from './interface.js';
import { decodeCursor, encodeCursor, pageSizeOf } from './paging.js';
import { applyPatch, patchIsValid } from './patch.js';

/** In-memory implementation of {@link VerificationConfigStoreBase}. */
export class InMemoryVerificationConfigStore extends VerificationConfigStoreBase {
  protected readonly byId = new Map<string, VerificationConfig>();

  /**
   * @param now - Clock used for the audit timestamps; tests pass a fixed one.
   */
  constructor(private readonly now: () => Date = () => new Date()) {
    super();
  }

  async list(
    filter: VerificationConfigFilter,
  ): Promise<VerificationConfigStoreResult<VerificationConfigPage>> {
    const after = filter.cursor === undefined ? null : decodeCursor(filter.cursor);
    if (filter.cursor !== undefined && after === null) {
      return fail('INVALID_CURSOR', 'the cursor is not valid');
    }
    const limit = pageSizeOf(filter.limit);
    const matching = [...this.byId.values()]
      .filter(
        (c) =>
          (filter.configType === undefined || c.configType === filter.configType) &&
          (filter.profileType === undefined || c.profileType === filter.profileType) &&
          (filter.schemaVersion === undefined || c.schemaVersion === filter.schemaVersion) &&
          (filter.status === 'all' || c.status === filter.status),
      )
      .sort(newestFirst)
      .filter(
        (c) => after === null || newestFirst({ createdAt: after.createdAt, id: after.id }, c) < 0,
      );
    const items = matching.slice(0, limit);
    const last = items.at(-1);
    return ok({
      items: items.map(copyOf),
      nextCursor:
        matching.length > limit && last
          ? encodeCursor({ createdAt: last.createdAt, id: last.id })
          : null,
    });
  }

  async create(
    input: CreateVerificationConfigInput,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const active = [...this.byId.values()].filter(
      (c) => c.status === 'active' && c.configType === input.configType,
    );
    if (
      active.some(
        (c) => c.profileType === input.profileType && c.schemaVersion === input.schemaVersion,
      )
    ) {
      return fail('VERIFICATION_CONFIG_EXISTS', 'an active config exists for this scope');
    }
    if (active.some((c) => c.attributesHash === input.attributesHash)) {
      return fail('VERIFICATION_CONFIG_DUPLICATE', 'an active config has the same content');
    }
    const at = this.now();
    const row: VerificationConfig = copyOf({
      id: randomUUID(),
      configType: input.configType,
      profileType: input.profileType,
      schemaVersion: input.schemaVersion,
      name: input.name,
      description: input.description,
      attributes: input.attributes,
      attributesHash: input.attributesHash,
      settings: input.settings,
      status: 'active',
      version: 1,
      createdAt: at,
      updatedAt: at,
      createdBy: actorUserId,
      updatedBy: actorUserId,
      retiredAt: null,
      retiredBy: null,
    });
    this.byId.set(row.id, row);
    return ok(copyOf(row));
  }

  async read(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    return this.readStored(id);
  }

  async readFresh(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    return this.readStored(id);
  }

  /** Returns a copy of the stored config, or `null` when no config has this id. */
  private readStored(id: string): VerificationConfigStoreResult<VerificationConfig | null> {
    const row = this.byId.get(id);
    return ok(row ? copyOf(row) : null);
  }

  async update(
    id: string,
    patch: UpdateVerificationConfigPatch,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    if (!patchIsValid(patch)) {
      return fail('INVALID_PATCH', 'attributes and attributesHash go together');
    }
    const current = this.byId.get(id);
    if (!current) return fail('VERIFICATION_CONFIG_NOT_FOUND', 'no config has this id');
    if (current.version !== expectedVersion) {
      return fail('VERSION_MISMATCH', 'the config changed since it was read');
    }
    if (current.status === 'retired') {
      return fail('VERIFICATION_CONFIG_RETIRED', 'a retired config cannot be changed');
    }
    const { changed, next } = applyPatch(current, patch);
    if (!changed) return ok(copyOf(current));
    const hashTaken = [...this.byId.values()].some(
      (c) =>
        c.id !== id &&
        c.status === 'active' &&
        c.configType === current.configType &&
        c.attributesHash === next.attributesHash,
    );
    if (hashTaken) {
      return fail('VERIFICATION_CONFIG_DUPLICATE', 'an active config has the same content');
    }
    const row = copyOf({
      ...current,
      ...next,
      version: current.version + 1,
      updatedAt: this.now(),
      updatedBy: actorUserId,
    });
    this.byId.set(id, row);
    return ok(copyOf(row));
  }

  async retire(
    id: string,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>> {
    const current = this.byId.get(id);
    if (!current) return fail('VERIFICATION_CONFIG_NOT_FOUND', 'no config has this id');
    if (current.status === 'retired') return ok(copyOf(current));
    if (current.version !== expectedVersion) {
      return fail('VERSION_MISMATCH', 'the config changed since it was read');
    }
    const at = this.now();
    const row: VerificationConfig = copyOf({
      ...current,
      status: 'retired',
      version: current.version + 1,
      updatedAt: at,
      updatedBy: actorUserId,
      retiredAt: at,
      retiredBy: actorUserId,
    });
    this.byId.set(id, row);
    return ok(copyOf(row));
  }

  async findActive(
    configType: VerificationConfigType,
    profileType: string,
    schemaVersion: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>> {
    const row = [...this.byId.values()].find(
      (c) =>
        c.status === 'active' &&
        c.configType === configType &&
        c.profileType === profileType &&
        c.schemaVersion === schemaVersion,
    );
    return ok(row ? copyOf(row) : null);
  }
}

/** Sort order of the list: creation time, then id, both descending. */
function newestFirst(
  a: Pick<VerificationConfig, 'createdAt' | 'id'>,
  b: Pick<VerificationConfig, 'createdAt' | 'id'>,
): number {
  const byTime = b.createdAt.getTime() - a.createdAt.getTime();
  if (byTime !== 0) return byTime;
  if (a.id === b.id) return 0;
  return a.id < b.id ? 1 : -1;
}

/** Deep copy, so callers and the store never share an object. */
function copyOf(config: VerificationConfig): VerificationConfig {
  return structuredClone(config);
}

function ok<T>(value: T): VerificationConfigStoreResult<T> {
  return { ok: true, value };
}

function fail(
  code: VerificationConfigStoreErrorCode,
  message: string,
): VerificationConfigStoreResult<never> {
  return { ok: false, error: { code, message } };
}
