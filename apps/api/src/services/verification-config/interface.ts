/**
 * Verification config store contract, in `@aggregator-dpg/api`.
 *
 * A verification config names the attributes of one profile type and schema
 * version that a config type uses, each with a required flag. The store is
 * the system of record (table `verification_configs`). It checks uniqueness,
 * versions and the retired state. The caller checks the content against the
 * profile type's schema and computes the content hash before a write.
 *
 * Every method returns `VerificationConfigStoreResult<T>` and never throws.
 */

import type {
  VerificationConfigAttribute,
  VerificationConfigStatus,
  VerificationConfigType,
} from '../../db/schema-types.js';

export type { VerificationConfigAttribute, VerificationConfigStatus, VerificationConfigType };

/** Page size of {@link VerificationConfigStoreBase.list} when the caller has no limit of its own. */
export const DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE = 20;

/** Largest page {@link VerificationConfigStoreBase.list} returns; a larger limit is lowered to it. */
export const MAX_VERIFICATION_CONFIG_PAGE_SIZE = 100;

/** One stored verification config. */
export interface VerificationConfig {
  /** Record id. Never changes. */
  id: string;
  configType: VerificationConfigType;
  /** Profile type id from `network.json`, e.g. `seeker`. */
  profileType: string;
  /** Item schema version of the profile type, e.g. `profile_1.0`. */
  schemaVersion: string;
  name: string;
  description: string | null;
  /** The attributes in display order. */
  attributes: VerificationConfigAttribute[];
  /** Hash of the config type, scope and attributes, as the caller computed it. */
  attributesHash: string;
  /** Values that belong to one config type. */
  settings: Record<string, unknown>;
  status: VerificationConfigStatus;
  /** Starts at 1 and goes up by one on every change. */
  version: number;
  createdAt: Date;
  updatedAt: Date;
  /** User id of the admin who created the config. */
  createdBy: string;
  /** User id of the admin who made the last change. */
  updatedBy: string;
  /** Set when the config is retired. */
  retiredAt: Date | null;
  /** User id of the admin who retired the config. */
  retiredBy: string | null;
}

/** Filter and paging of {@link VerificationConfigStoreBase.list}. An absent or `undefined` field does not filter. */
export interface VerificationConfigFilter {
  configType?: VerificationConfigType | undefined;
  profileType?: string | undefined;
  schemaVersion?: string | undefined;
  /** `all` returns active and retired configs. */
  status: VerificationConfigStatus | 'all';
  /**
   * Page size. Lowered to {@link MAX_VERIFICATION_CONFIG_PAGE_SIZE}; a value
   * that is not a positive integer becomes {@link DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE}.
   */
  limit: number;
  /** `nextCursor` of the previous page. */
  cursor?: string | undefined;
}

/** One page of configs. */
export interface VerificationConfigPage {
  items: VerificationConfig[];
  /** Pass as `cursor` to read the next page; `null` on the last page. */
  nextCursor: string | null;
}

/** Fields of a new config. The store sets the id, status, version and audit fields. */
export interface CreateVerificationConfigInput {
  configType: VerificationConfigType;
  profileType: string;
  schemaVersion: string;
  name: string;
  description: string | null;
  attributes: VerificationConfigAttribute[];
  /** Hash of the config type, scope and `attributes`, computed by the caller. */
  attributesHash: string;
  settings: Record<string, unknown>;
}

/** Fields to change. An absent or `undefined` field keeps its stored value. */
export interface UpdateVerificationConfigPatch {
  name?: string | undefined;
  /** `null` clears the description. */
  description?: string | null | undefined;
  /** Replaces the whole list. Send `attributesHash` with it. */
  attributes?: VerificationConfigAttribute[] | undefined;
  /** Hash for the new `attributes`. Send `attributes` with it. */
  attributesHash?: string | undefined;
  /** Replaces the whole object. */
  settings?: Record<string, unknown> | undefined;
}

/** Codes a store method can fail with. */
export type VerificationConfigStoreErrorCode =
  /** No config has this id. */
  | 'VERIFICATION_CONFIG_NOT_FOUND'
  /** An active config already has this type, profile type and schema version. */
  | 'VERIFICATION_CONFIG_EXISTS'
  /** An active config of this type already has this content hash. */
  | 'VERIFICATION_CONFIG_DUPLICATE'
  /** The config is retired and cannot be changed. */
  | 'VERIFICATION_CONFIG_RETIRED'
  /** The stored version differs from the version the caller expected. */
  | 'VERSION_MISMATCH'
  /** The list cursor was not issued by this store. */
  | 'INVALID_CURSOR'
  /** The patch has `attributes` without `attributesHash`, or the reverse. */
  | 'INVALID_PATCH'
  /** The database call failed. */
  | 'DB_UNAVAILABLE';

/** A store failure. `message` holds no config content and no driver text. */
export interface VerificationConfigStoreError {
  code: VerificationConfigStoreErrorCode;
  message: string;
}

/** Outcome of a store method. */
export type VerificationConfigStoreResult<T> =
  { ok: true; value: T } | { ok: false; error: VerificationConfigStoreError };

/** Store of verification configs. */
export abstract class VerificationConfigStoreBase {
  /**
   * Lists configs, newest first (creation time, then id, both descending).
   *
   * @param filter - Filters, page size and cursor.
   * @returns The page; `INVALID_CURSOR` for a cursor this store did not issue.
   */
  abstract list(
    filter: VerificationConfigFilter,
  ): Promise<VerificationConfigStoreResult<VerificationConfigPage>>;

  /**
   * Creates an active config at version 1.
   *
   * @param input - The content, with the hash the caller computed.
   * @param actorUserId - The acting admin's user id; stored as creator and last editor.
   * @returns The config. `VERIFICATION_CONFIG_EXISTS` when an active config has the
   *   same type, profile type and schema version; otherwise
   *   `VERIFICATION_CONFIG_DUPLICATE` when an active config of the type has the same hash.
   */
  abstract create(
    input: CreateVerificationConfigInput,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>>;

  /**
   * Reads one config, active or retired.
   *
   * @param id - The config id.
   * @returns The config, or `null` when no config has this id.
   */
  abstract read(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>>;

  /**
   * Reads one config from the system of record, never from a cache.
   *
   * A caller that compares the version with the one its own caller sent, or
   * that builds a change on the stored content, uses this instead of `read`.
   *
   * @param id - The config id.
   * @returns The config as stored now, or `null` when no config has this id.
   */
  abstract readFresh(id: string): Promise<VerificationConfigStoreResult<VerificationConfig | null>>;

  /**
   * Changes an active config when its version is the expected one.
   *
   * The version check and the write are one atomic step. A patch that changes
   * nothing returns the config as stored, with the same version.
   *
   * @param id - The config id.
   * @param patch - The fields to change.
   * @param expectedVersion - The version the caller last read.
   * @param actorUserId - The acting admin's user id; stored as last editor.
   * @returns The config at version + 1. Fails, in this order, with `INVALID_PATCH`,
   *   `VERIFICATION_CONFIG_NOT_FOUND`, `VERSION_MISMATCH`, `VERIFICATION_CONFIG_RETIRED`
   *   or `VERIFICATION_CONFIG_DUPLICATE`.
   */
  abstract update(
    id: string,
    patch: UpdateVerificationConfigPatch,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>>;

  /**
   * Retires an active config when its version is the expected one.
   *
   * The row stays readable. Its scope and hash are free for a new config.
   * A config that is already retired is returned as stored, whatever
   * `expectedVersion` is.
   *
   * @param id - The config id.
   * @param expectedVersion - The version the caller last read.
   * @param actorUserId - The acting admin's user id; stored as `retiredBy` and last editor.
   * @returns The retired config at version + 1. Fails with
   *   `VERIFICATION_CONFIG_NOT_FOUND` or `VERSION_MISMATCH`.
   */
  abstract retire(
    id: string,
    expectedVersion: number,
    actorUserId: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig>>;

  /**
   * Finds the active config of one type and scope.
   *
   * @param configType - The config type.
   * @param profileType - The profile type id.
   * @param schemaVersion - The item schema version.
   * @returns The active config, or `null` when there is none.
   */
  abstract findActive(
    configType: VerificationConfigType,
    profileType: string,
    schemaVersion: string,
  ): Promise<VerificationConfigStoreResult<VerificationConfig | null>>;
}
