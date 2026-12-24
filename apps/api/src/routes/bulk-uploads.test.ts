/**
 * Tests for the bulk-uploads route surface (`/v1/bulk-uploads*`).
 *
 * Covers the full lifecycle: template download, create (upload
 * instructions), start (storage stat + attestation + enqueue), list, single read,
 * and the errors.csv signed-download endpoint — including the auth wrapper,
 * aggregator-type enforcement, the fail-closed consent-ledger attestation
 * write, and every upstream-failure branch (store, storage, queue, Redis).
 *
 * @module apps/api/routes/bulk-uploads.test
 */

import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import ExcelJS from 'exceljs';
import type { FastifyInstance } from 'fastify';
import { buildApp } from '../app.js';
import { _setAccessTokenVerifier, _resetJwks } from '../services/auth/access-token.js';
import { config } from '../config.js';
import { _setNetworkConfig } from '../services/network-config.js';
import { buildBlueDotConfig } from '@aggregator-dpg/network-config/testing';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';
import {
  _setBulkUploadsStore,
  BulkUploadsStoreBase,
} from '../services/bulk-uploads-store/index.js';
import type {
  BulkUpload,
  CreateBulkUploadInput,
  ListBulkUploadsOptions,
  ListBulkUploadsResult,
  StoreResult,
} from '../services/bulk-uploads-store/index.js';
import { ConsentLedgerFake } from '@aggregator-dpg/consent-ledger/testing';
import { _setConsentLedger } from '../services/consent-ledger/index.js';
import { UpstreamError, type BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { _setObjectStorage } from '@aggregator-dpg/object-storage';
import type { CreateUploadInput } from '@aggregator-dpg/object-storage/interface';
import { err } from '@aggregator-dpg/shared-primitives/result';
import { FakeObjectStorage } from '@aggregator-dpg/object-storage/testing';
import { _setRedis } from '../services/redis/index.js';
import { InMemoryJobTokenStore } from '@aggregator-dpg/queue/job-token/testing';
import { _setJobTokenStore } from '../services/job-tokens/index.js';
import { UserStoreFake, _setUserStore, buildCoordinator } from '../services/user-store/index.js';
import { ACTING_ACCOUNT_HEADER } from '@aggregator-dpg/shared-primitives/user-org';
import { getIdentityStore } from '../services/identity-store/index.js';
import {
  OrganisationStoreFake,
  buildOrganisation,
  _setOrganisationStore,
} from '../services/organisation-store/index.js';

// Hoisted so the vi.mock factories can reference them (mocks are hoisted
// above module code).
const { enqueueBulkFileProcessMock, loadConsentConfigMock } = vi.hoisted(() => ({
  enqueueBulkFileProcessMock: vi.fn(),
  loadConsentConfigMock: vi.fn(),
}));

vi.mock('../services/bulk-queue/index.js', () => ({
  enqueueBulkFileProcess: enqueueBulkFileProcessMock,
}));

vi.mock('@aggregator-dpg/config-loader/fs', () => ({
  loadConsentConfig: loadConsentConfigMock,
}));

/** Rows the fake DB (`../db/client.js`) hands back for onboarding-rollup reads. */
interface FakeOnboardingRow {
  batchId: string | null;
  total: number | null;
  passed: number;
  failed: number;
  skipped: number;
}

let onboardingRows: FakeOnboardingRow[] = [];
const dbUpdateSpy = vi.fn();

/** Minimal thenable that also exposes `.limit()`, mirroring drizzle's chain. */
function chainable(rows: FakeOnboardingRow[]) {
  return {
    limit(n: number) {
      return Promise.resolve(rows.slice(0, n));
    },
    then(onFulfilled: (v: FakeOnboardingRow[]) => unknown, onRejected?: (e: unknown) => unknown) {
      return Promise.resolve(rows).then(onFulfilled, onRejected);
    },
  };
}

vi.mock('../db/client.js', () => ({
  getDb: () => ({
    update: (_table: unknown) => ({
      set: (vals: Record<string, unknown>) => ({
        where: (_cond: unknown) => {
          dbUpdateSpy(vals);
          return Promise.resolve();
        },
      }),
    }),
    select: (_cols: unknown) => ({
      from: (_table: unknown) => ({
        where: (_cond: unknown) => chainable(onboardingRows),
      }),
    }),
  }),
}));

/** In-memory fake for `BulkUploadsStoreBase` (the package has no shipped fake). */
class BulkUploadsStoreFake extends BulkUploadsStoreBase {
  private rows = new Map<string, BulkUpload>();
  private seq = 0;
  /** Force the next call (by method name) to return this error instead. */
  private failNext = new Map<string, { code: string }>();

  seed(rows: BulkUpload[]): void {
    for (const r of rows) this.rows.set(r.id, r);
  }

  /** Test helper: make the next call to `method` resolve with a DB error. */
  failOnce(method: 'create' | 'findById' | 'list' | 'markUploaded', code: string): void {
    this.failNext.set(method, { code });
  }

  private takeFailure(method: string): { code: string } | undefined {
    const f = this.failNext.get(method);
    if (f) this.failNext.delete(method);
    return f;
  }

  async create(input: CreateBulkUploadInput): Promise<StoreResult<BulkUpload>> {
    const fail = this.takeFailure('create');
    if (fail) return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'db down' } };
    this.seq += 1;
    const now = new Date('2026-08-01T00:00:00.000Z');
    const row: BulkUpload = {
      id: `upload-${this.seq}`,
      userId: input.userId,
      participantType: input.participantType,
      storageKey: input.storageKey,
      contentFingerprint: null,
      status: 'pending',
      statusReason: null,
      errorsCsvStorageKey: null,
      schemaId: input.schemaId,
      schemaVersion: input.schemaVersion,
      uploadedBy: input.uploadedBy,
      lastProgressAt: null,
      createdAt: now,
      updatedAt: now,
      completedAt: null,
      verificationConfirmed: null,
      verified: 0,
      notVerifiedMissingFields: 0,
      verificationNotRecorded: 0,
    };
    this.rows.set(row.id, row);
    return { ok: true, value: row };
  }

  async findById(id: string, userId: string): Promise<StoreResult<BulkUpload | null>> {
    const fail = this.takeFailure('findById');
    if (fail) return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'db down' } };
    const row = this.rows.get(id);
    if (!row || row.userId !== userId) return { ok: true, value: null };
    return { ok: true, value: row };
  }

  async list(
    userId: string,
    options: ListBulkUploadsOptions,
  ): Promise<StoreResult<ListBulkUploadsResult>> {
    const fail = this.takeFailure('list');
    if (fail) return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'db down' } };
    const all = [...this.rows.values()]
      .filter(
        (r) =>
          r.userId === userId && r.status !== 'pending' && r.statusReason !== 'upload_abandoned',
      )
      .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime() || b.id.localeCompare(a.id));
    const afterIdx = options.after
      ? all.findIndex(
          (r) =>
            r.createdAt.getTime() < options.after!.createdAt.getTime() ||
            (r.createdAt.getTime() === options.after!.createdAt.getTime() &&
              r.id < options.after!.id),
        )
      : -1;
    const start = options.after ? (afterIdx === -1 ? all.length : afterIdx) : options.offset;
    return {
      ok: true,
      value: {
        rows: all.slice(start, start + options.limit),
        total: all.length,
      },
    };
  }

  async markUploaded(
    id: string,
    userId: string,
    contentFingerprint: string,
    verificationConfirmed: boolean | null,
  ): Promise<StoreResult<BulkUpload>> {
    const fail = this.takeFailure('markUploaded');
    if (fail) return { ok: false, error: { code: 'DB_UNAVAILABLE', message: 'db down' } };
    const row = this.rows.get(id);
    if (!row || row.userId !== userId) {
      return { ok: false, error: { code: 'NOT_FOUND', message: 'not found' } };
    }
    if (row.status !== 'pending' && row.status !== 'uploaded') {
      return { ok: false, error: { code: 'INVALID_TRANSITION', message: 'bad transition' } };
    }
    const updated: BulkUpload = {
      ...row,
      status: 'uploaded',
      contentFingerprint,
      verificationConfirmed,
      updatedAt: new Date(),
    };
    this.rows.set(id, updated);
    return { ok: true, value: updated };
  }

  async deletePending(id: string, userId: string): Promise<StoreResult<void>> {
    const row = this.rows.get(id);
    if (row && row.userId === userId && row.status === 'pending') {
      this.rows.delete(id);
    }
    return { ok: true, value: undefined };
  }

  /** Test-only convenience: force a row's status (bypasses the state machine). */
  setStatus(id: string, status: BulkUpload['status'], extra: Partial<BulkUpload> = {}): void {
    const row = this.rows.get(id);
    if (!row) throw new Error(`no row ${id}`);
    this.rows.set(id, { ...row, status, ...extra });
  }

  get(id: string): BulkUpload | undefined {
    return this.rows.get(id);
  }
}

function buildUpload(overrides: Partial<BulkUpload> = {}): BulkUpload {
  const now = new Date('2026-08-01T00:00:00.000Z');
  return {
    id: 'upload-fixed',
    userId: AGG_A,
    participantType: 'seeker',
    storageKey: 'bulk-uploads/agg-a/upload-fixed/raw.csv',
    contentFingerprint: null,
    status: 'pending',
    statusReason: null,
    errorsCsvStorageKey: null,
    schemaId: 'participant-seeker',
    schemaVersion: 'v1',
    uploadedBy: 'kc-1',
    lastProgressAt: null,
    createdAt: now,
    updatedAt: now,
    completedAt: null,
    verificationConfirmed: null,
    verified: 0,
    notVerifiedMissingFields: 0,
    verificationNotRecorded: 0,
    ...overrides,
  };
}

const AGG_A = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const UPLOAD_REF = {
  area: 'bulk-uploads',
  key: 'bulk-uploads/agg-a/upload-fixed/raw.csv',
} as const;
const ERRORS_REF = { area: 'bulk-uploads', key: 'bulk-uploads/upload-1/errors.csv' } as const;
const AGG_B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const AGG_BOTH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const AGG_ALL = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';

/** Coordinators keyed by id. The token claim, not these rows, decides what they may upload. */
function seedCoordinators(): UserStoreFake {
  const users = new UserStoreFake();
  users.seed([
    buildCoordinator({ id: AGG_A, orgSlug: 'agg-a', serves: ['seeker'], status: 'active' }),
    buildCoordinator({ id: AGG_B, orgSlug: 'agg-b', serves: ['seeker'], status: 'active' }),
    buildCoordinator({
      id: AGG_BOTH,
      orgSlug: 'agg-both',
      serves: ['seeker', 'provider'],
      status: 'active',
    }),
    buildCoordinator({ id: AGG_ALL, orgSlug: 'agg-all', serves: [], status: 'active' }),
  ]);
  return users;
}

const VALID_CONSENT_CFG = {
  audiences: {
    aggregator: {
      documents: {
        terms: { current_version: 1 },
        privacy: { current_version: 1 },
        bulk_upload_attestation: { current_version: 1 },
      },
    },
  },
};

describe('bulk-uploads routes', () => {
  let app: FastifyInstance;
  let store: BulkUploadsStoreFake;
  let consentLedger: ConsentLedgerFake;
  let redisHmget: ReturnType<typeof vi.fn>;
  let redisHget: ReturnType<typeof vi.fn>;
  let storage: FakeObjectStorage;

  beforeEach(async () => {
    _resetJwks();
    process.env.KEYCLOAK_URL = 'http://kc.local';
    process.env.KEYCLOAK_REALM = 'aggregator';

    onboardingRows = [];
    dbUpdateSpy.mockClear();

    enqueueBulkFileProcessMock.mockReset().mockResolvedValue(undefined);
    loadConsentConfigMock.mockReset().mockResolvedValue(VALID_CONSENT_CFG);

    storage = new FakeObjectStorage();
    _setObjectStorage(storage);

    _setNetworkConfig(buildBlueDotConfig());

    store = new BulkUploadsStoreFake();
    _setBulkUploadsStore(store);

    consentLedger = new ConsentLedgerFake();
    _setConsentLedger(consentLedger);

    redisHmget = vi.fn().mockResolvedValue(['0', '0', '0']);
    redisHget = vi.fn().mockResolvedValue(null);
    _setRedis({ hmget: redisHmget, hget: redisHget } as never);
    _setUserStore(seedCoordinators());

    _setAccessTokenVerifier(async (token) => {
      if (token === 'no-agg-id') {
        return { sub: 'kc-noagg', decision_made: 'approved' };
      }
      if (token === 'pending') {
        return { sub: 'kc-1', user_id: AGG_A, decision_made: 'pending' };
      }
      if (token === 'seeker-approved') {
        return {
          sub: 'kc-1',
          user_id: AGG_A,
          aggregator_type: 'seeker',
          decision_made: 'approved',
        };
      }
      if (token === 'provider-approved') {
        return {
          sub: 'kc-2',
          user_id: AGG_A,
          aggregator_type: 'provider',
          decision_made: 'approved',
        };
      }
      if (token === 'no-type-approved') {
        return { sub: 'kc-3', user_id: AGG_A, decision_made: 'approved' };
      }
      if (token === 'both-approved') {
        return {
          sub: 'kc-5',
          user_id: AGG_BOTH,
          aggregator_type: ['seeker', 'provider'],
          decision_made: 'approved',
        };
      }
      if (token === 'all-approved') {
        return { sub: 'kc-6', user_id: AGG_ALL, decision_made: 'approved' };
      }
      if (token === 'seeker-approved-b') {
        return {
          sub: 'kc-4',
          user_id: AGG_B,
          aggregator_type: 'seeker',
          decision_made: 'approved',
        };
      }
      throw new Error('invalid token');
    });

    app = await buildApp();
  });

  afterAll(async () => {
    await app?.close();
    _setBulkUploadsStore(null);
    _setConsentLedger(null);
    _setRedis(null);
    _setUserStore(null);
    _setAccessTokenVerifier(null);
    _setNetworkConfig(null);
  });

  const AUTH = (token: string) => ({ authorization: `Bearer ${token}` });

  // ── GET /v1/bulk-uploads/template ───────────────────────────────────────

  describe('GET /v1/bulk-uploads/template', () => {
    // ── format=xlsx (#564) ───────────────────────────────────────────────
    // The workbook exists to prevent upload errors CSV cannot describe, so the
    // assertions that matter are that it is a real workbook, that it is derived
    // from the SCHEMA rather than the curated CSV sample, and that its columns
    // still match what the parser accepts.

    it('returns a workbook for format=xlsx', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker&format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain(
        'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      );
      // One workbook per participant type, named for it.
      expect(res.headers['content-disposition']).toContain('seeker-template.xlsx');
      // An .xlsx is a ZIP: the magic bytes prove bytes survived the response
      // path rather than being decoded as text somewhere.
      expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');
    });

    it('builds the workbook from the live schema, not from any shipped artifact', async () => {
      // The shipped `bulk-samples/*.csv` were deleted for rotting (24 columns
      // against a 36-column schema, 18 of 20 rows failing on stale enums), so
      // the columns must come from the network config in force. Renaming a
      // property there has to change the header.
      const cfg = buildBlueDotConfig();
      const seeker = cfg.domains['seeker']!;
      _setNetworkConfig({
        ...cfg,
        domains: {
          ...cfg.domains,
          seeker: {
            ...seeker,
            schema: {
              type: 'object',
              required: ['renamedByConfig'],
              properties: { renamedByConfig: { type: 'string', title: 'Renamed' } },
            },
          },
        },
      });
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker&format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.rawPayload.subarray(0, 2).toString('latin1')).toBe('PK');

      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.rawPayload as unknown as ExcelJS.Buffer);
      const header = wb.getWorksheet('4. Enter your seekers')!.getRow(1).getCell(1).value;
      expect(String(header)).toBe('renamedByConfig');
      _setNetworkConfig(buildBlueDotConfig());
    });

    it('still serves CSV when format is omitted', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
    });

    it('rejects an unknown format rather than silently serving CSV', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker&format=pdf',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
    });

    it('enforces the aggregator type on the xlsx path too', async () => {
      // The workbook is per participant type now, so the gate applies to it
      // exactly as it does to the CSV — a seeker coordinator has no business
      // downloading the provider grid.
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=provider&format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(403);
    });

    it('requires participant_type for xlsx, as for csv', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe('SCHEMA_VALIDATION');
    });

    it('carries the four operator-facing tabs for that one type', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker&format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(res.rawPayload as unknown as ExcelJS.Buffer);
      expect(wb.worksheets.map((s) => s.name)).toEqual([
        '1. Instructions',
        'Lists',
        '2. Allowed values',
        '3. Sample data',
        '4. Enter your seekers',
      ]);
    });

    it('401s without a token', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
      });
      expect(res.statusCode).toBe(401);
    });

    it('401s when the token has no user_id claim', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('no-agg-id'),
      });
      expect(res.statusCode).toBe(401);
    });

    it('403 NOT_APPROVED when decision_made is pending', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('pending'),
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe('NOT_APPROVED');
    });

    it('400 SCHEMA_VALIDATION when participant_type is missing', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe('SCHEMA_VALIDATION');
    });

    it('400 SCHEMA_VALIDATION when participant_type is not a valid domain', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=bogus',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
    });

    it('403 DOMAIN_NOT_SERVED when the token carries no profile type, whatever the stored row says', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('no-type-approved'),
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe('DOMAIN_NOT_SERVED');
    });

    it('403 DOMAIN_NOT_SERVED when requesting a domain the coordinator does not serve', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=provider',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe('DOMAIN_NOT_SERVED');
    });

    it('accepts a second profile type the token claim carries', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=provider',
        headers: AUTH('both-approved'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-disposition']).toContain('provider-template.csv');
    });

    it('403 DOMAIN_NOT_SERVED for a coordinator with no profile types', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=provider',
        headers: AUTH('all-approved'),
      });
      expect(res.statusCode).toBe(403);
    });

    it('does not read the coordinator row to check the profile type', async () => {
      const users = seedCoordinators();
      users.findById = async () => ({
        ok: false,
        error: { code: 'DB_UNAVAILABLE', message: 'down' },
      });
      _setUserStore(users);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      _setUserStore(seedCoordinators());
    });

    it('200s with a schema-generated CSV', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/csv');
      expect(res.headers['content-disposition']).toContain('seeker-template.csv');
    });

    it('serves a CSV header matching the workbook, so one cannot drift', async () => {
      // The operator fills the workbook's grid and exports it to CSV, and an
      // API caller generates from the CSV template. Both have to be the file
      // `bulk-row-process` accepts, so their headers must be identical — the
      // divergence the deleted shipped samples had introduced.
      const csv = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('seeker-approved'),
      });
      const xlsx = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker&format=xlsx',
        headers: AUTH('seeker-approved'),
      });
      const wb = new ExcelJS.Workbook();
      await wb.xlsx.load(xlsx.rawPayload as unknown as ExcelJS.Buffer);
      const sheetHeader: string[] = [];
      wb.getWorksheet('4. Enter your seekers')!
        .getRow(1)
        .eachCell((c) => sheetHeader.push(String(c.value)));

      expect(sheetHeader.join(',')).toBe(csv.body.split('\n')[0]);
    });

    it('500 INTERNAL when the schema loader cannot resolve the participant schema', async () => {
      const broken: ResolvedNetworkConfig = {
        ...buildBlueDotConfig(),
        domains: {}, // domainIds still advertises 'seeker'/'provider' but domains is empty
      };
      _setNetworkConfig(broken);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/template?participant_type=seeker',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
      _setNetworkConfig(buildBlueDotConfig());
    });
  });

  // ── POST /v1/bulk-uploads ────────────────────────────────────────────────

  describe('POST /v1/bulk-uploads', () => {
    it('401s without a token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('400 SCHEMA_VALIDATION on an empty participant_type', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: '' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('400 SCHEMA_VALIDATION when participant_type is not a live domain', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'bogus' },
      });
      expect(res.statusCode).toBe(400);
    });

    it('403 DOMAIN_NOT_SERVED when creating for a domain the coordinator does not serve', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'provider' },
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe('DOMAIN_NOT_SERVED');
    });

    it('201s for a second served domain', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('both-approved'),
        payload: { participant_type: 'provider' },
      });
      expect(res.statusCode).toBe(201);
      expect((res.json() as Record<string, unknown>).schema_id).toBe('participant-provider');
    });

    it('503 DB_UNAVAILABLE when the store fails to reserve the row', async () => {
      store.failOnce('create', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(503);
      expect((res.json() as { error: { code: string } }).error.code).toBe('DB_UNAVAILABLE');
    });

    it('500 INTERNAL and the row stays pending when signing the upload fails', async () => {
      storage.failNext('createUpload', new UpstreamError('storage down'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
      expect(store.get('upload-1')?.status).toBe('pending');
      expect(dbUpdateSpy).not.toHaveBeenCalled();
    });

    it('500 INTERNAL and the row stays pending when signing the PUT upload_url fails', async () => {
      class FailsSecondSign extends FakeObjectStorage {
        private signs = 0;
        override async createUpload(input: CreateUploadInput) {
          this.signs += 1;
          if (this.signs === 2) return err(new UpstreamError('storage down'));
          return super.createUpload(input);
        }
      }
      _setObjectStorage(new FailsSecondSign());
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
      expect(store.get('upload-1')?.status).toBe('pending');
      expect(dbUpdateSpy).not.toHaveBeenCalled();
    });

    it('201s with upload instructions on success', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json() as Record<string, unknown>;
      const upload = body.upload as {
        method: string;
        url: string;
        headers: Record<string, string>;
        form_fields: Record<string, string>;
      };
      expect(upload.method).toBe('POST');
      expect(upload.headers).toEqual({});
      expect(upload.form_fields['Content-Type']).toBe('text/csv');
      expect(body.upload_url).not.toBe(upload.url);
      expect(body.content_type).toBe('text/csv');
      expect(body.s3_key).toBe(`bulk-uploads/${AGG_A}/upload-1/raw.csv`);
      expect(body.status).toBe('pending');
      expect(body.schema_id).toBe('participant-seeker');
      expect(body.schema_version).toBe('v1');
      expect(dbUpdateSpy).toHaveBeenCalledWith(
        expect.objectContaining({ storageKey: `bulk-uploads/${AGG_A}/upload-1/raw.csv` }),
      );
    });
    it('keeps upload_url as a working PUT URL on the same key', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
        payload: { participant_type: 'seeker' },
      });
      expect(res.statusCode).toBe(201);
      const body = res.json() as { upload_url: string; s3_key: string };
      const status = storage.upload(
        {
          method: 'PUT',
          url: body.upload_url,
          headers: { 'Content-Type': 'text/csv' },
          formFields: {},
          expiresAt: '',
        },
        Buffer.alloc(config.BULK_UPLOAD_MAX_BYTES + 1),
      );
      expect(status).toBe(204);
      expect(storage.read({ area: 'bulk-uploads', key: body.s3_key })?.length).toBe(
        config.BULK_UPLOAD_MAX_BYTES + 1,
      );
    });
  });

  // ── POST /v1/bulk-uploads/:id/start ──────────────────────────────────────

  describe('POST /v1/bulk-uploads/:id/start', () => {
    it('401s without a token', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(401);
    });

    it('503 DB_UNAVAILABLE when findById fails', async () => {
      store.failOnce('findById', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(503);
    });

    it('403 FORBIDDEN when the upload belongs to another aggregator (no enumeration leak)', async () => {
      store.seed([buildUpload({ id: 'upload-x', userId: AGG_B })]);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-x/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(403);
      expect((res.json() as { error: { code: string } }).error.code).toBe('FORBIDDEN');
    });

    it('403 FORBIDDEN when the upload id does not exist', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/does-not-exist/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(403);
    });

    it('is idempotent (200, no storage/enqueue work) when already past pending/uploaded', async () => {
      store.seed([buildUpload({ id: 'upload-done', userId: AGG_A, status: 'completed' })]);
      storage.failNext('stat', new UpstreamError('must not be called'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-done/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(200);
      expect((res.json() as { status: string }).status).toBe('completed');
      expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
    });

    it('400 CONSENT_REQUIRED when attestation is not true', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: {},
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CONSENT_REQUIRED');
    });

    it('400 SCHEMA_VALIDATION when the stored object is missing', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('not found');
      expect((res.json() as { error: { fields: { reason: string } } }).error.fields.reason).toBe(
        'upload_missing',
      );
    });

    it('400 SCHEMA_VALIDATION when the stored key is still the pending placeholder', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, storageKey: 'pending' })]);
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('not found');
    });

    it('500 INTERNAL and the row stays pending when the storage stat fails', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      storage.failNext('stat', new UpstreamError('storage down'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
      expect(store.get('upload-1')?.status).toBe('pending');
    });

    it('400 SCHEMA_VALIDATION when the uploaded CSV is empty', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(0));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('empty');
      expect(storage.read(UPLOAD_REF)).toBeUndefined();
      expect((res.json() as { error: { fields: { reason: string } } }).error.fields.reason).toBe(
        'empty',
      );
    });

    it('400 SCHEMA_VALIDATION when the uploaded CSV exceeds the max size', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(config.BULK_UPLOAD_MAX_BYTES + 1));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('too large');
      expect((res.json() as { error: { fields: { reason: string } } }).error.fields.reason).toBe(
        'too_large',
      );
      expect(storage.read(UPLOAD_REF)).toBeUndefined();
    });

    it('still answers 400 too large and logs a warning when deleting the rejected file fails', async () => {
      const warn = vi.fn();
      const child = app.log.child.bind(app.log);
      const childSpy = vi.spyOn(app.log, 'child').mockImplementation(((
        ...args: Parameters<typeof child>
      ) => {
        const logger = child(...args);
        logger.warn = warn as never;
        return logger;
      }) as never);
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(config.BULK_UPLOAD_MAX_BYTES + 1));
      storage.failNext('delete', new UpstreamError('delete failed'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      childSpy.mockRestore();
      expect(res.statusCode).toBe(400);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('too large');
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          status: 'failure',
          reason: 'rejected_upload_delete_failed',
          storage_key: UPLOAD_REF.key,
          error: 'delete failed',
        }),
      );
    });

    it('accepts a file of exactly the max size', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(config.BULK_UPLOAD_MAX_BYTES));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(200);
      expect(storage.read(UPLOAD_REF)).toBeDefined();
    });

    it('500 CONSENT_WRITE_FAILED when consent config fails to load (fail-closed)', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      loadConsentConfigMock.mockRejectedValueOnce(new Error('config disk error'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CONSENT_WRITE_FAILED');
      // No state transition and no enqueue happened — fail-closed.
      expect(store.get('upload-1')?.status).toBe('pending');
      expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
    });

    it('500 CONSENT_WRITE_FAILED when the bulk_upload_attestation document is not configured', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      loadConsentConfigMock.mockResolvedValueOnce({
        audiences: {
          aggregator: {
            documents: { terms: { current_version: 1 }, privacy: { current_version: 1 } },
          },
        },
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CONSENT_WRITE_FAILED');
    });

    it('500 CONSENT_WRITE_FAILED when the ledger write itself fails', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      consentLedger.recordRegistrationConsent = async () => ({
        success: false as const,
        error: Object.assign(new Error('ledger down'), {
          name: 'UpstreamError',
          code: 'CONSENT_INSERT_FAILED',
        }) as BaseError,
      });
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('CONSENT_WRITE_FAILED');
    });

    it('503 DB_UNAVAILABLE when markUploaded fails', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      store.failOnce('markUploaded', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(503);
    });

    it('500 INTERNAL when enqueue fails after the row is already marked uploaded', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      enqueueBulkFileProcessMock.mockRejectedValueOnce(new Error('redis down'));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
      // The row is left 'uploaded' — recovery is via the worker watchdog, not a retry here.
      expect(store.get('upload-1')?.status).toBe('uploaded');
    });

    it('carries the consent versions current at upload start in the file job', async () => {
      _setNetworkConfig(
        buildBlueDotConfig({
          participantConsent: {
            documents: {
              terms: { current_version: 7, versions: [] },
              privacy: { current_version: 6, versions: [] },
              profile_creation: { current_version: 5, versions: [] },
            },
          },
        }),
      );
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(200);
      expect(enqueueBulkFileProcessMock.mock.calls[0]?.[0]).toMatchObject({
        consentVersions: { terms: 7, privacy: 6, profile_creation: 5 },
      });
    });

    it('200s and enqueues the file-process job on success', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
      storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      const res = await app.inject({
        method: 'POST',
        url: '/v1/bulk-uploads/upload-1/start',
        headers: AUTH('seeker-approved'),
        payload: { attestation: true },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { status: string; upload_id: string };
      expect(body.status).toBe('uploaded');
      expect(enqueueBulkFileProcessMock).toHaveBeenCalledWith(
        expect.objectContaining({
          uploadId: 'upload-1',
          userId: AGG_A,
          s3Key: 'bulk-uploads/agg-a/upload-fixed/raw.csv',
        }),
      );
      expect(enqueueBulkFileProcessMock.mock.calls[0]?.[0]).not.toHaveProperty('aggregatorId');
      const ledgerRows = consentLedger.list();
      expect(ledgerRows).toHaveLength(1);
      expect(ledgerRows[0]?.source).toBe('bulk_upload:upload-1:v1');
    });

    it("stores the coordinator's offline token with the upload", async () => {
      const tokens = new InMemoryJobTokenStore();
      _setJobTokenStore(tokens);
      try {
        store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
        storage.seed(UPLOAD_REF, Buffer.alloc(1000));
        const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
        const offline = `${b64({})}.${b64({ sub: 'kc-1', azp: 'aggregator-portal', typ: 'Offline' })}.s`;
        const res = await app.inject({
          method: 'POST',
          url: '/v1/bulk-uploads/upload-1/start',
          headers: { ...AUTH('seeker-approved'), 'x-job-refresh-token': offline },
          payload: { attestation: true },
        });
        expect(res.statusCode).toBe(200);
        expect(tokens.tokens.get('bu:upload-1:token')?.refreshToken).toBe(offline);
      } finally {
        _setJobTokenStore(undefined);
      }
    });

    describe('job token', () => {
      const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
      const offline = `${b64({})}.${b64({ sub: 'kc-1', azp: 'aggregator-portal', typ: 'Offline' })}.s`;
      let tokens: InMemoryJobTokenStore;
      const startUpload = (headers: Record<string, string> = {}) =>
        app.inject({
          method: 'POST',
          url: '/v1/bulk-uploads/upload-1/start',
          headers: { ...AUTH('seeker-approved'), ...headers },
          payload: { attestation: true },
        });

      beforeEach(() => {
        tokens = new InMemoryJobTokenStore();
        _setJobTokenStore(tokens);
        store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
        storage.seed(UPLOAD_REF, Buffer.alloc(1000));
      });
      afterEach(() => {
        _setJobTokenStore(undefined);
        config.JOB_TOKEN_REQUIRED = false;
      });

      it('lives as long as the upload keys', async () => {
        const res = await startUpload({ 'x-job-refresh-token': offline });
        expect(res.statusCode).toBe(200);
        expect(tokens.ttls.get('bu:upload-1:token')).toBe(config.BULK_UPLOAD_REDIS_TTL_SECONDS);
      });

      it('is not stored when the state change fails', async () => {
        store.failOnce('markUploaded', 'DB_UNAVAILABLE');
        const res = await startUpload({ 'x-job-refresh-token': offline });
        expect(res.statusCode).toBe(503);
        expect(tokens.tokens.size).toBe(0);
      });

      it("removes an earlier start's token when this start has none", async () => {
        await tokens.put(
          'bu:upload-1:token',
          { clientId: 'aggregator-portal', subject: 'kc-1', refreshToken: offline },
          60,
        );
        const res = await startUpload();
        expect(res.statusCode).toBe(200);
        expect(tokens.tokens.size).toBe(0);
      });

      it('runs on the service token without one while not required', async () => {
        const res = await startUpload();
        expect(res.statusCode).toBe(200);
        expect(enqueueBulkFileProcessMock).toHaveBeenCalledTimes(1);
      });

      it('refuses the start without a usable token when required, before any state change', async () => {
        config.JOB_TOKEN_REQUIRED = true;
        const res = await startUpload();
        expect(res.statusCode).toBe(400);
        expect(res.json()).toMatchObject({ error: { code: 'JOB_TOKEN_REQUIRED' } });
        expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
        expect(consentLedger.list()).toHaveLength(0);
      });

      it('answers 503 when required and the token cannot be stored', async () => {
        config.JOB_TOKEN_REQUIRED = true;
        tokens.failNextPut(new UpstreamError('redis down'));
        const res = await startUpload({ 'x-job-refresh-token': offline });
        expect(res.statusCode).toBe(503);
        expect(res.json()).toMatchObject({ error: { code: 'JOB_TOKEN_STORE_UNAVAILABLE' } });
        expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
      });
    });

    describe('verification confirmation', () => {
      const withVerification = (bulk_upload_confirmation: 'mandatory' | 'optional') =>
        _setNetworkConfig({
          ...buildBlueDotConfig(),
          features: {
            domains: {
              seeker: {
                verification: {
                  enabled: true,
                  level: 'verification',
                  bulk_upload_confirmation,
                  fields: { required: [], optional: [] },
                },
              },
            },
          },
        });

      const start = (payload: Record<string, unknown>) =>
        app.inject({
          method: 'POST',
          url: '/v1/bulk-uploads/upload-1/start',
          headers: AUTH('seeker-approved'),
          payload,
        });

      beforeEach(() => {
        store.seed([buildUpload({ id: 'upload-1', userId: AGG_A })]);
        storage.seed(UPLOAD_REF, Buffer.alloc(1000));
        loadConsentConfigMock.mockResolvedValue({
          audiences: {
            aggregator: {
              documents: {
                ...VALID_CONSENT_CFG.audiences.aggregator.documents,
                bulk_upload_verification: { current_version: 2 },
              },
            },
          },
        });
      });

      it('400 VERIFICATION_CONFIRMATION_REQUIRED when mandatory and not ticked', async () => {
        withVerification('mandatory');
        const res = await start({ attestation: true });
        expect(res.statusCode).toBe(400);
        expect((res.json() as { error: { code: string } }).error.code).toBe(
          'VERIFICATION_CONFIRMATION_REQUIRED',
        );
        expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
      });

      it('records the confirmation in the ledger and on the upload when ticked', async () => {
        withVerification('mandatory');
        const res = await start({ attestation: true, verification_confirmed: true });
        expect(res.statusCode).toBe(200);
        expect((res.json() as { verification_confirmed: boolean }).verification_confirmed).toBe(
          true,
        );
        expect(store.get('upload-1')?.verificationConfirmed).toBe(true);
        expect(consentLedger.list().map((r) => r.source)).toEqual([
          'bulk_upload:upload-1:v1',
          'bulk_upload_verification:upload-1:v2',
        ]);
      });

      it('starts unconfirmed when optional and not ticked', async () => {
        withVerification('optional');
        const res = await start({ attestation: true, verification_confirmed: false });
        expect(res.statusCode).toBe(200);
        expect(store.get('upload-1')?.verificationConfirmed).toBe(false);
        expect(consentLedger.list()).toHaveLength(1);
      });

      it('ignores the field when verification is off', async () => {
        const res = await start({ attestation: true, verification_confirmed: true });
        expect(res.statusCode).toBe(200);
        expect(store.get('upload-1')?.verificationConfirmed).toBeNull();
        expect(consentLedger.list()).toHaveLength(1);
      });

      it('500 CONSENT_WRITE_FAILED when the confirmation wording is not configured', async () => {
        withVerification('mandatory');
        loadConsentConfigMock.mockResolvedValue(VALID_CONSENT_CFG);
        const res = await start({ attestation: true, verification_confirmed: true });
        expect(res.statusCode).toBe(500);
        expect(enqueueBulkFileProcessMock).not.toHaveBeenCalled();
      });
    });
  });

  // ── GET /v1/bulk-uploads ─────────────────────────────────────────────────

  describe('GET /v1/bulk-uploads', () => {
    it('401s without a token', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/bulk-uploads' });
      expect(res.statusCode).toBe(401);
    });

    it('400 SCHEMA_VALIDATION when limit is out of bounds', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?limit=0',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
    });

    it('400 SCHEMA_VALIDATION when offset is negative', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?offset=-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
    });

    it('503 DB_UNAVAILABLE when the store fails', async () => {
      store.failOnce('list', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(503);
    });

    it('200s with per-row counters from the right source per status', async () => {
      store.seed([
        buildUpload({ id: 'u-uploaded', userId: AGG_A, status: 'uploaded' }),
        buildUpload({ id: 'u-live', userId: AGG_A, status: 'row_processing' }),
        buildUpload({ id: 'u-done', userId: AGG_A, status: 'completed' }),
      ]);
      onboardingRows = [{ batchId: 'u-done', total: 10, passed: 8, failed: 2, skipped: 0 }];
      redisHmget.mockResolvedValue(['3', '1', '0']);
      redisHget.mockResolvedValue('4');

      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?limit=10&offset=0',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        items: Array<{ upload_id: string; total_rows: number | null; passed: number }>;
        total: number;
        limit: number;
        offset: number;
      };
      expect(body.total).toBe(3);
      expect(body.limit).toBe(10);
      expect(body.offset).toBe(0);
      const byId = new Map(body.items.map((i) => [i.upload_id, i]));
      expect(byId.get('u-uploaded')).toMatchObject({ total_rows: null, passed: 0 });
      expect(byId.get('u-live')).toMatchObject({ total_rows: 4, passed: 3 });
      expect(byId.get('u-done')).toMatchObject({ total_rows: 10, passed: 8 });
    });

    it('pages with next_cursor until the last page', async () => {
      store.seed([
        buildUpload({
          id: 'u-1',
          userId: AGG_A,
          status: 'completed',
          createdAt: new Date('2026-01-01T00:00:01Z'),
        }),
        buildUpload({
          id: 'u-2',
          userId: AGG_A,
          status: 'completed',
          createdAt: new Date('2026-01-01T00:00:02Z'),
        }),
        buildUpload({
          id: 'u-3',
          userId: AGG_A,
          status: 'completed',
          createdAt: new Date('2026-01-01T00:00:03Z'),
        }),
      ]);
      const first = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?limit=2',
        headers: AUTH('seeker-approved'),
      });
      const p1 = first.json() as { items: Array<{ upload_id: string }>; next_cursor?: string };
      expect(p1.items.map((i) => i.upload_id)).toEqual(['u-3', 'u-2']);
      expect(p1.next_cursor).toEqual(expect.any(String));

      const second = await app.inject({
        method: 'GET',
        url: `/v1/bulk-uploads?limit=2&cursor=${encodeURIComponent(p1.next_cursor ?? '')}`,
        headers: AUTH('seeker-approved'),
      });
      const p2 = second.json() as { items: Array<{ upload_id: string }>; next_cursor?: string };
      expect(p2.items.map((i) => i.upload_id)).toEqual(['u-1']);
      expect(p2.next_cursor).toBeUndefined();
    });

    it('400s when cursor and offset are combined', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?cursor=abc&offset=0',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
    });

    it('400s on a malformed cursor', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads?cursor=not-a-cursor',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(400);
      expect(res.json()).toMatchObject({ code: 'schema_validation' });
    });

    it('only returns uploads scoped to the caller aggregator', async () => {
      store.seed([
        buildUpload({ id: 'mine', userId: AGG_A, status: 'completed' }),
        buildUpload({ id: 'theirs', userId: AGG_B, status: 'completed' }),
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
      });
      const body = res.json() as { items: Array<{ upload_id: string }> };
      expect(body.items.map((i) => i.upload_id)).toEqual(['mine']);
    });

    it('lists the uploads of the coordinator an owner acts as', async () => {
      const ADMIN = 'adadadad-adad-4ada-8ada-adadadadadad';
      const ORG = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';
      const users = seedCoordinators();
      users.seed([
        buildCoordinator({
          id: AGG_B,
          orgSlug: 'agg-b',
          serves: ['seeker'],
          status: 'active',
          parentOrgId: ORG,
          signalstackOrgId: 'org-b',
        }),
      ]);
      _setUserStore(users);
      const orgs = new OrganisationStoreFake();
      orgs.seed([buildOrganisation({ id: ORG, status: 'active', ownerUserId: ADMIN })]);
      _setOrganisationStore(orgs);
      await getIdentityStore().link(ADMIN, 'keycloak', 'kc-noagg', 'admin');
      await getIdentityStore().link(AGG_B, 'keycloak', 'kc-noagg', 'coordinator');
      store.seed([
        buildUpload({ id: 'mine', userId: AGG_A, status: 'completed' }),
        buildUpload({ id: 'acting', userId: AGG_B, status: 'completed' }),
      ]);
      try {
        const res = await app.inject({
          method: 'GET',
          url: '/v1/bulk-uploads',
          headers: { ...AUTH('no-agg-id'), [ACTING_ACCOUNT_HEADER]: AGG_B },
        });
        expect(res.statusCode).toBe(200);
        const body = res.json() as { items: Array<{ upload_id: string }> };
        expect(body.items.map((i) => i.upload_id)).toEqual(['acting']);
      } finally {
        _setOrganisationStore(null);
      }
    });

    it('leaves out uploads that were never started', async () => {
      store.seed([
        buildUpload({ id: 'never-started', userId: AGG_A, status: 'pending' }),
        buildUpload({
          id: 'abandoned',
          userId: AGG_A,
          status: 'failed',
          statusReason: 'upload_abandoned',
        }),
        buildUpload({ id: 'started', userId: AGG_A, status: 'uploaded' }),
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads',
        headers: AUTH('seeker-approved'),
      });
      const body = res.json() as { items: Array<{ upload_id: string }>; total: number };
      expect(body.items.map((i) => i.upload_id)).toEqual(['started']);
      expect(body.total).toBe(1);
    });
  });

  // ── GET /v1/bulk-uploads/:id ─────────────────────────────────────────────

  describe('GET /v1/bulk-uploads/:id', () => {
    it('401s without a token', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/bulk-uploads/upload-1' });
      expect(res.statusCode).toBe(401);
    });

    it('503 DB_UNAVAILABLE when findById fails', async () => {
      store.failOnce('findById', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(503);
    });

    it('403 FORBIDDEN for a cross-aggregator read (no enumeration leak)', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_B })]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(403);
    });

    it('200s with ZERO_COUNTS for a pending upload', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'pending' })]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { total_rows: number | null; passed: number };
      expect(body.total_rows).toBeNull();
      expect(body.passed).toBe(0);
    });

    it('200s with onboarding-rollup counts for a completed upload', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'completed' })]);
      onboardingRows = [{ batchId: 'upload-1', total: 20, passed: 18, failed: 2, skipped: 0 }];
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { total_rows: number | null; passed: number; failed: number };
      expect(body.total_rows).toBe(20);
      expect(body.passed).toBe(18);
      expect(body.failed).toBe(2);
    });

    it('returns the verification counters of a completed upload', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          verificationConfirmed: true,
          verified: 15,
          notVerifiedMissingFields: 2,
          verificationNotRecorded: 1,
        }),
      ]);
      onboardingRows = [{ batchId: 'upload-1', total: 20, passed: 18, failed: 2, skipped: 0 }];
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.json()).toMatchObject({
        verification_confirmed: true,
        verified: 15,
        not_verified_missing_fields: 2,
        verification_not_recorded: 1,
      });
    });

    it('returns live verification counters for an in-flight upload', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'row_processing' })]);
      redisHmget.mockResolvedValue(['5', '2', '1', '4', '1', null]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.json()).toMatchObject({
        passed: 5,
        verified: 4,
        not_verified_missing_fields: 1,
        verification_not_recorded: 0,
      });
    });

    it('falls back to ZERO_COUNTS when the onboarding rollup row is missing for a completed upload', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'completed' })]);
      onboardingRows = [];
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { total_rows: number | null };
      expect(body.total_rows).toBeNull();
    });

    it('200s with Redis-backed live counters for an in-flight upload', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'row_processing' })]);
      redisHmget.mockResolvedValue(['5', '2', '1']);
      redisHget.mockResolvedValue('20');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        total_rows: number | null;
        passed: number;
        failed: number;
        skipped: number;
      };
      expect(body).toMatchObject({ total_rows: 20, passed: 5, failed: 2, skipped: 1 });
    });

    it('falls back to ZERO_COUNTS when Redis is unreachable', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'row_processing' })]);
      redisHmget.mockRejectedValue(new Error('redis down'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { total_rows: number | null; passed: number };
      expect(body.total_rows).toBeNull();
      expect(body.passed).toBe(0);
    });
  });

  // ── GET /v1/bulk-uploads/:id/errors.csv ──────────────────────────────────

  describe('GET /v1/bulk-uploads/:id/errors.csv', () => {
    it('401s without a token', async () => {
      const res = await app.inject({ method: 'GET', url: '/v1/bulk-uploads/upload-1/errors.csv' });
      expect(res.statusCode).toBe(401);
    });

    it('503 DB_UNAVAILABLE when findById fails', async () => {
      store.failOnce('findById', 'DB_UNAVAILABLE');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(503);
    });

    it('403 FORBIDDEN for a cross-aggregator request', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_B })]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(403);
    });

    it('410 BULK_UPLOAD_NOT_READY when the upload has not completed', async () => {
      store.seed([buildUpload({ id: 'upload-1', userId: AGG_A, status: 'row_processing' })]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(410);
      expect((res.json() as { error: { code: string } }).error.code).toBe('BULK_UPLOAD_NOT_READY');
    });

    it('404 NOT_FOUND when the upload completed clean (no errors.csv key)', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: null,
        }),
      ]);
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(404);
      expect((res.json() as { error: { detail: string } }).error.detail).toContain('all rows');
    });

    it('404 NOT_FOUND when the stored errors.csv key does not match the canonical layout', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: 'some/other/path.csv',
        }),
      ]);
      storage.failNext('createDownloadUrl', new UpstreamError('must not be called'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(404);
    });

    it('404 NOT_FOUND when the errors.csv key names another aggregator', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: `bulk-uploads/${AGG_B}/upload-1/errors.csv`,
        }),
      ]);
      storage.failNext('createDownloadUrl', new UpstreamError('must not be called'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(404);
    });

    it('200s and signs the owner-first errors.csv key as stored', async () => {
      const key = `bulk-uploads/${AGG_A}/upload-1/errors.csv`;
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: key,
        }),
      ]);
      storage.seed({ area: 'bulk-uploads', key }, Buffer.from('row,error\n'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as { url: string; s3_key: string };
      expect(body.url).toBe(`fake://${key}?filename=errors.csv`);
      expect(body.s3_key).toBe(key);
    });

    it('404 NOT_FOUND when the errors report is no longer in storage', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: 'bulk-uploads/upload-1/errors.csv',
        }),
      ]);
      const createDownloadUrl = vi.spyOn(storage, 'createDownloadUrl');
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(404);
      const error = (res.json() as { error: { code: string; detail: string } }).error;
      expect(error.code).toBe('NOT_FOUND');
      expect(error.detail).toBe('This errors report is no longer available.');
      expect(createDownloadUrl).not.toHaveBeenCalled();
    });

    it('500 when checking the errors report in storage fails', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: 'bulk-uploads/upload-1/errors.csv',
        }),
      ]);
      storage.failNext('stat', new UpstreamError('storage down'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
    });

    it('500 INTERNAL when signing the download URL fails', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: 'bulk-uploads/upload-1/errors.csv',
        }),
      ]);
      storage.seed(ERRORS_REF, Buffer.from('row,error\n'));
      storage.failNext('createDownloadUrl', new UpstreamError('storage down'));
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(500);
      expect((res.json() as { error: { code: string } }).error.code).toBe('INTERNAL');
    });

    it('200s with a signed download URL + final counts on success', async () => {
      store.seed([
        buildUpload({
          id: 'upload-1',
          userId: AGG_A,
          status: 'completed',
          errorsCsvStorageKey: 'bulk-uploads/upload-1/errors.csv',
        }),
      ]);
      storage.seed(ERRORS_REF, Buffer.from('row,error\n'));
      onboardingRows = [{ batchId: 'upload-1', total: 5, passed: 3, failed: 2, skipped: 0 }];
      const res = await app.inject({
        method: 'GET',
        url: '/v1/bulk-uploads/upload-1/errors.csv',
        headers: AUTH('seeker-approved'),
      });
      expect(res.statusCode).toBe(200);
      const body = res.json() as {
        url: string;
        s3_key: string;
        counts: { total_rows: number | null; failed: number };
      };
      expect(body.url).toBe('fake://bulk-uploads/upload-1/errors.csv?filename=errors.csv');
      expect(body.s3_key).toBe('bulk-uploads/upload-1/errors.csv');
      expect(body.counts.total_rows).toBe(5);
      expect(body.counts.failed).toBe(2);
    });
  });

  // Sanity check that the aggregator-scoping in these fakes actually matches
  // the auth token used across the suite (guards against a copy-paste bug in
  // the fixtures above making every "cross-aggregator" test vacuously pass).
  it('sanity: seeker-approved-b resolves to AGG_B for future cross-agg tests', async () => {
    store.seed([buildUpload({ id: 'cross-check', userId: AGG_B })]);
    const res = await app.inject({
      method: 'GET',
      url: '/v1/bulk-uploads/cross-check',
      headers: AUTH('seeker-approved-b'),
    });
    expect(res.statusCode).toBe(200);
  });
});
