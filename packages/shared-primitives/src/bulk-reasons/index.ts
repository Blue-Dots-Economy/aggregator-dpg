/**
 * Reason codes a bulk upload can fail with, shared by the worker that stores
 * them in `status_reason` and the portal that shows them.
 *
 * Every code needs a sentence under `onboarding.csv.recent.reason` in each of
 * the portal's message files.
 */

/** Every code stored in a bulk upload's `status_reason`, before any `: detail` suffix. */
export const BULK_UPLOAD_FAILURE_REASONS = [
  'encoding_unsupported',
  'header_mismatch',
  'empty_csv',
  'row_cap_exceeded',
  'row_size_exceeded',
  'schema_unavailable',
  'coordinator_access_ended',
  'coordinator_token_missing',
  'system_error',
  'upload_abandoned',
  'processing_stuck',
] as const;

/** One bulk-upload failure reason code. */
export type BulkUploadFailureReason = (typeof BULK_UPLOAD_FAILURE_REASONS)[number];
