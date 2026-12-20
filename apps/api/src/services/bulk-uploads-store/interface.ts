/**
 * Bulk uploads store contract.
 *
 * Persistence port for the `bulk_uploads` table. Tracks per-CSV-upload
 * lifecycle (pending → uploaded → file_validating → row_processing →
 * completed | failed) and counters.
 */

export type BulkUploadStatus =
  | 'pending'
  | 'uploaded'
  | 'file_validating'
  | 'file_failed'
  | 'row_processing'
  | 'finalising'
  | 'completed'
  | 'failed';

export interface BulkUpload {
  id: string;
  userId: string;
  participantType: string;
  storageKey: string;
  contentFingerprint: string | null;
  status: BulkUploadStatus;
  statusReason: string | null;
  errorsCsvStorageKey: string | null;
  schemaId: string;
  schemaVersion: string;
  uploadedBy: string;
  lastProgressAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  completedAt: Date | null;
  /** The uploader's verification confirmation; `null` when verification is off for the participant type. */
  verificationConfirmed: boolean | null;
  /** Final verification counters, written when the upload completes. */
  verified: number;
  notVerifiedMissingFields: number;
  verificationNotRecorded: number;
}

export interface CreateBulkUploadInput {
  userId: string;
  participantType: string;
  storageKey: string;
  schemaId: string;
  schemaVersion: string;
  uploadedBy: string;
}

export type StoreError =
  | { code: 'NOT_FOUND'; message: string }
  | { code: 'INVALID_TRANSITION'; message: string }
  | { code: 'DB_UNAVAILABLE'; message: string };

export type StoreResult<T> = { ok: true; value: T } | { ok: false; error: StoreError };

export interface ListBulkUploadsOptions {
  limit: number;
  offset: number;
  /** Keyset position: rows strictly after this one (newest first). `offset` is ignored when set. */
  after?: { createdAt: Date; id: string } | undefined;
}

export interface ListBulkUploadsResult {
  rows: BulkUpload[];
  total: number;
}

export abstract class BulkUploadsStoreBase {
  /** Create a new upload row in `pending` status. */
  abstract create(input: CreateBulkUploadInput): Promise<StoreResult<BulkUpload>>;
  /** Find by id; cross-aggregator access blocked at the API layer (caller passes userId). */
  abstract findById(id: string, userId: string): Promise<StoreResult<BulkUpload | null>>;
  /**
   * Paginated list scoped to one aggregator. Most-recent first.
   *
   * Leaves out uploads that never started: `pending` ones, and the ones the
   * worker's watchdog failed as `upload_abandoned`.
   */
  abstract list(
    userId: string,
    options: ListBulkUploadsOptions,
  ): Promise<StoreResult<ListBulkUploadsResult>>;
  /**
   * Transition `pending` → `uploaded` and record the content fingerprint of
   * the uploaded file.
   *
   * Idempotent: a row already `uploaded` with the same fingerprint is returned as is.
   * Any status other than `pending` or `uploaded` returns INVALID_TRANSITION.
   *
   * @param verificationConfirmed - The uploader's verification confirmation, `null` when verification is off.
   */
  abstract markUploaded(
    id: string,
    userId: string,
    contentFingerprint: string,
    verificationConfirmed: boolean | null,
  ): Promise<StoreResult<BulkUpload>>;
  /** Delete a row that is still `pending`. */
  abstract deletePending(id: string, userId: string): Promise<StoreResult<void>>;
}
