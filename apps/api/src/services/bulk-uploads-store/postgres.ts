/**
 * Postgres adapter for the bulk uploads store.
 *
 * Wraps Drizzle queries against `bulk_uploads`. All errors map to the
 * `StoreError` codes.
 */

import { and, desc, eq, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { logger } from '../../logger.js';
import { bulkUploads, type BulkUploadRow } from '../../db/schema.js';
import { getDb } from '../../db/client.js';
import {
  BulkUploadsStoreBase,
  type BulkUpload,
  type CreateBulkUploadInput,
  type ListBulkUploadsOptions,
  type ListBulkUploadsResult,
  type StoreResult,
} from './interface.js';
import { errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';

export class PostgresBulkUploadsStore extends BulkUploadsStoreBase {
  async create(input: CreateBulkUploadInput): Promise<StoreResult<BulkUpload>> {
    const start = Date.now();
    try {
      const rows = await getDb()
        .insert(bulkUploads)
        .values({
          userId: input.userId,
          participantType: input.participantType,
          storageKey: input.storageKey,
          schemaId: input.schemaId,
          schemaVersion: input.schemaVersion,
          uploadedBy: input.uploadedBy,
          // status defaults to 'pending' via the column default.
        })
        .returning();
      const row = rows[0];
      if (!row) {
        return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'no row returned' } };
      }
      logger.info({
        operation: 'bulkUploadsStore.create',
        status: 'success',
        latency_ms: Date.now() - start,
        upload_id: row.id,
        aggregator_id: row.userId,
      });
      return { ok: true, value: toDomain(row) };
    } catch (err: unknown) {
      logger.error({
        operation: 'bulkUploadsStore.create',
        status: 'failure',
        error: errorMessage(err),
        error_type: errorType(err),
        latency_ms: Date.now() - start,
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async findById(id: string, userId: string): Promise<StoreResult<BulkUpload | null>> {
    try {
      const rows = await getDb()
        .select()
        .from(bulkUploads)
        .where(and(eq(bulkUploads.id, id), eq(bulkUploads.userId, userId)))
        .limit(1);
      const row = rows[0];
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (err: unknown) {
      logger.error({
        operation: 'bulkUploadsStore.findById',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async list(
    userId: string,
    options: ListBulkUploadsOptions,
  ): Promise<StoreResult<ListBulkUploadsResult>> {
    // Millisecond precision: a JS Date cursor cannot carry Postgres microseconds.
    const createdMs = sql`date_trunc('milliseconds', ${bulkUploads.createdAt})`;
    const { after } = options;
    const afterCursor = after
      ? or(
          lt(createdMs, after.createdAt),
          and(eq(createdMs, after.createdAt), lt(bulkUploads.id, after.id)),
        )
      : undefined;
    try {
      const where = and(
        eq(bulkUploads.userId, userId),
        ne(bulkUploads.status, 'pending'),
        or(isNull(bulkUploads.statusReason), ne(bulkUploads.statusReason, 'upload_abandoned')),
      );
      const [rows, totalRows] = await Promise.all([
        getDb()
          .select()
          .from(bulkUploads)
          .where(and(where, afterCursor))
          .orderBy(desc(createdMs), desc(bulkUploads.id))
          .limit(options.limit)
          .offset(after ? 0 : options.offset),
        getDb()
          .select({ count: sql<number>`count(*)::int` })
          .from(bulkUploads)
          .where(where),
      ]);
      const total = totalRows[0]?.count ?? 0;
      return { ok: true, value: { rows: rows.map(toDomain), total } };
    } catch (err: unknown) {
      logger.error({
        operation: 'bulkUploadsStore.list',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async deletePending(id: string, userId: string): Promise<StoreResult<void>> {
    try {
      await getDb()
        .delete(bulkUploads)
        .where(
          and(
            eq(bulkUploads.id, id),
            eq(bulkUploads.userId, userId),
            eq(bulkUploads.status, 'pending'),
          ),
        );
      return { ok: true, value: undefined };
    } catch (err: unknown) {
      logger.error({
        operation: 'bulkUploadsStore.deletePending',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async markUploaded(
    id: string,
    userId: string,
    contentFingerprint: string,
    verificationConfirmed: boolean | null,
  ): Promise<StoreResult<BulkUpload>> {
    const start = Date.now();
    // Read the current state, then write with a status guard.
    const existing = await this.findById(id, userId);
    if (!existing.ok) return existing;
    if (!existing.value) {
      return { ok: false, error: { code: 'NOT_FOUND', message: `upload not found: ${id}` } };
    }
    const current = existing.value;
    if (current.status !== 'pending' && current.status !== 'uploaded') {
      return {
        ok: false,
        error: {
          code: 'INVALID_TRANSITION',
          message: `cannot mark uploaded from status=${current.status}`,
        },
      };
    }
    if (
      current.status === 'uploaded' &&
      current.contentFingerprint === contentFingerprint &&
      current.verificationConfirmed === verificationConfirmed
    ) {
      return { ok: true, value: current };
    }
    try {
      // The status guard stops a concurrent caller moving a later row back to `uploaded`.
      const rows = await getDb()
        .update(bulkUploads)
        .set({
          status: 'uploaded',
          contentFingerprint,
          verificationConfirmed,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(bulkUploads.id, id),
            eq(bulkUploads.userId, userId),
            inArray(bulkUploads.status, ['pending', 'uploaded']),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) {
        // The status moved on between the read and the write.
        return {
          ok: false,
          error: {
            code: 'INVALID_TRANSITION',
            message: `markUploaded raced — row no longer in pending/uploaded`,
          },
        };
      }
      logger.info({
        operation: 'bulkUploadsStore.markUploaded',
        status: 'success',
        latency_ms: Date.now() - start,
        upload_id: id,
      });
      return { ok: true, value: toDomain(row) };
    } catch (err: unknown) {
      logger.error({
        operation: 'bulkUploadsStore.markUploaded',
        status: 'failure',
        error: errorMessage(err),
        latency_ms: Date.now() - start,
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }
}

function toDomain(row: BulkUploadRow): BulkUpload {
  return {
    id: row.id,
    userId: row.userId,
    participantType: row.participantType,
    storageKey: row.storageKey,
    contentFingerprint: row.contentFingerprint,
    status: row.status,
    statusReason: row.statusReason,
    errorsCsvStorageKey: row.errorsCsvStorageKey,
    schemaId: row.schemaId,
    schemaVersion: row.schemaVersion,
    uploadedBy: row.uploadedBy,
    lastProgressAt: row.lastProgressAt,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    completedAt: row.completedAt,
    verificationConfirmed: row.verificationConfirmed,
    verified: row.verified,
    notVerifiedMissingFields: row.notVerifiedMissingFields,
    verificationNotRecorded: row.verificationNotRecorded,
  };
}
