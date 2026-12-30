/**
 * Postgres registration-links store (`@aggregator-dpg/api`).
 *
 * Queries `registration_links` and maps driver errors to `StoreError` codes.
 */

import { and, desc, eq, lt, or, sql } from 'drizzle-orm';
import { logger } from '../../logger.js';
import { users, registrationLinks, type RegistrationLinkRow } from '../../db/schema.js';
import { getDb } from '../../db/client.js';
import { PG_UNIQUE_VIOLATION, pgErrorCode } from '../../db/pg-error.js';
import {
  RegistrationLinksStoreBase,
  type CreateRegistrationLinkInput,
  type ListRegistrationLinksOptions,
  type ListRegistrationLinksResult,
  type RegistrationLink,
  type RegistrationLinkStatus,
  type StoreResult,
  type UpdateDraftInput,
} from './interface.js';
import { errorMessage, errorType } from '@aggregator-dpg/shared-primitives/errors';

export class PostgresRegistrationLinksStore extends RegistrationLinksStoreBase {
  async create(input: CreateRegistrationLinkInput): Promise<StoreResult<RegistrationLink>> {
    const start = Date.now();
    try {
      const rows = await getDb()
        .insert(registrationLinks)
        .values({
          userId: input.userId,
          slug: input.slug,
          domain: input.domain,
          context: input.context,
          status: input.status ?? 'draft',
          registrationMode: input.registrationMode ?? 'form',
          voiceBotKey: input.voiceBotKey ?? null,
          expiresAt: input.expiresAt ?? null,
          createdBy: input.createdBy,
        })
        .returning();
      const row = rows[0];
      if (!row) {
        return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'no row returned' } };
      }
      logger.info({
        operation: 'registrationLinksStore.create',
        status: 'success',
        latency_ms: Date.now() - start,
        link_id: row.id,
        aggregator_id: row.userId,
      });
      return { ok: true, value: toDomain(row) };
    } catch (err: unknown) {
      const code = pgErrorCode(err);
      if (code === PG_UNIQUE_VIOLATION) {
        return {
          ok: false,
          error: { code: 'SLUG_COLLISION', message: 'slug already in use' },
        };
      }
      logger.error({
        operation: 'registrationLinksStore.create',
        status: 'failure',
        error: errorMessage(err),
        error_type: errorType(err),
        latency_ms: Date.now() - start,
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async findBySlug(slug: string): Promise<StoreResult<RegistrationLink | null>> {
    try {
      const rows = await getDb()
        .select()
        .from(registrationLinks)
        .where(eq(registrationLinks.slug, slug))
        .limit(1);
      const row = rows[0];
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (err: unknown) {
      logger.error({
        operation: 'registrationLinksStore.findBySlug',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async findByOrgAndSlug(
    orgSlug: string,
    slug: string,
  ): Promise<StoreResult<RegistrationLink | null>> {
    try {
      const rows = await getDb()
        .select({ link: registrationLinks })
        .from(registrationLinks)
        .innerJoin(users, eq(registrationLinks.userId, users.id))
        .where(and(eq(users.signalstackOrgSlug, orgSlug), eq(registrationLinks.slug, slug)))
        .limit(1);
      const row = rows[0]?.link;
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (err: unknown) {
      logger.error({
        operation: 'registrationLinksStore.findByOrgAndSlug',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async findById(id: string, userId: string): Promise<StoreResult<RegistrationLink | null>> {
    try {
      const rows = await getDb()
        .select()
        .from(registrationLinks)
        .where(and(eq(registrationLinks.id, id), eq(registrationLinks.userId, userId)))
        .limit(1);
      const row = rows[0];
      return { ok: true, value: row ? toDomain(row) : null };
    } catch (err: unknown) {
      logger.error({
        operation: 'registrationLinksStore.findById',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async list(
    userId: string,
    options: ListRegistrationLinksOptions,
  ): Promise<StoreResult<ListRegistrationLinksResult>> {
    // Millisecond precision: a JS Date cursor cannot carry Postgres microseconds.
    const createdMs = sql`date_trunc('milliseconds', ${registrationLinks.createdAt})`;
    const { after } = options;
    const afterCursor = after
      ? or(
          lt(createdMs, after.createdAt),
          and(eq(createdMs, after.createdAt), lt(registrationLinks.id, after.id)),
        )
      : undefined;
    try {
      const where = options.status
        ? and(eq(registrationLinks.userId, userId), eq(registrationLinks.status, options.status))
        : eq(registrationLinks.userId, userId);
      const [rows, totalRows] = await Promise.all([
        getDb()
          .select()
          .from(registrationLinks)
          .where(and(where, afterCursor))
          .orderBy(desc(createdMs), desc(registrationLinks.id))
          .limit(options.limit)
          .offset(after ? 0 : options.offset),
        getDb()
          .select({ count: sql<number>`count(*)::int` })
          .from(registrationLinks)
          .where(where),
      ]);
      const total = totalRows[0]?.count ?? 0;
      return {
        ok: true,
        value: { rows: rows.map(toDomain), total },
      };
    } catch (err: unknown) {
      logger.error({
        operation: 'registrationLinksStore.list',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async updateDraft(
    id: string,
    userId: string,
    patch: UpdateDraftInput,
  ): Promise<StoreResult<RegistrationLink>> {
    const start = Date.now();
    try {
      const set: Record<string, unknown> = { updatedAt: new Date() };
      if (patch.slug !== undefined) set.slug = patch.slug;
      if (patch.context !== undefined) set.context = patch.context;
      if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
      const rows = await getDb()
        .update(registrationLinks)
        .set(set)
        .where(
          and(
            eq(registrationLinks.id, id),
            eq(registrationLinks.userId, userId),
            // Only drafts are editable; live rows have published their QR and public URL.
            eq(registrationLinks.status, 'draft'),
          ),
        )
        .returning();
      const row = rows[0];
      if (!row) {
        return {
          ok: false,
          error: { code: 'NOT_FOUND', message: `draft link not found: ${id}` },
        };
      }
      logger.info({
        operation: 'registrationLinksStore.updateDraft',
        status: 'success',
        latency_ms: Date.now() - start,
        link_id: row.id,
        aggregator_id: row.userId,
        slug_changed: patch.slug !== undefined,
      });
      return { ok: true, value: toDomain(row) };
    } catch (err: unknown) {
      const code = pgErrorCode(err);
      if (code === PG_UNIQUE_VIOLATION) {
        return {
          ok: false,
          error: { code: 'SLUG_COLLISION', message: 'slug already in use' },
        };
      }
      logger.error({
        operation: 'registrationLinksStore.updateDraft',
        status: 'failure',
        error: errorMessage(err),
        latency_ms: Date.now() - start,
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }

  async updateStatus(
    id: string,
    userId: string,
    nextStatus: RegistrationLinkStatus,
  ): Promise<StoreResult<RegistrationLink>> {
    try {
      const rows = await getDb()
        .update(registrationLinks)
        .set({ status: nextStatus, updatedAt: new Date() })
        .where(and(eq(registrationLinks.id, id), eq(registrationLinks.userId, userId)))
        .returning();
      const row = rows[0];
      if (!row) {
        return { ok: false, error: { code: 'NOT_FOUND', message: `link not found: ${id}` } };
      }
      return { ok: true, value: toDomain(row) };
    } catch (err: unknown) {
      logger.error({
        operation: 'registrationLinksStore.updateStatus',
        status: 'failure',
        error: errorMessage(err),
      });
      return { ok: false, error: { code: 'DB_UNAVAILABLE', message: errorMessage(err) } };
    }
  }
}

function toDomain(row: RegistrationLinkRow): RegistrationLink {
  return {
    id: row.id,
    userId: row.userId,
    orgId: row.orgId,
    slug: row.slug,
    domain: row.domain,
    context: row.context,
    registrationMode: typeof row.registrationMode === 'string' ? row.registrationMode : 'form',
    voiceBotKey: row.voiceBotKey,
    qrObjectKey: row.qrObjectKey,
    status: row.status,
    expiresAt: row.expiresAt,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}
