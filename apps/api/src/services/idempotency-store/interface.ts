/**
 * Idempotency-key store contract for the API (`@aggregator-dpg/api`).
 *
 * Keeps each retry key with a hash of its request body and the first response, so a retried
 * request is answered without running again.
 */

import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

/** How long a finished request's response is kept, as the API standard sets. */
export const IDEMPOTENCY_RESPONSE_TTL_SECONDS = 24 * 60 * 60;

/** How long a request counts as running; longer than any request this store guards. */
export const IDEMPOTENCY_RUNNING_TTL_SECONDS = 120;

/** One retry key, scoped to the caller. */
export interface IdempotencyEntryKey {
  /** The route's own name, so two routes never share a key. */
  namespace: string;
  /** Who sent the request, e.g. the user id. */
  scope: string;
  /** The `Idempotency-Key` header. */
  key: string;
  /** Hash of the request body and path. */
  bodyHash: string;
}

/**
 * What {@link IdempotencyStoreBase.begin} found.
 *
 * `started`: no earlier request; run it, and pass `token` to `release` if it fails. `replay`: return `response`. `reused`: the key came with
 * another body. `running`: the first request has not finished.
 */
export type IdempotencyBegin =
  | { kind: 'started'; token: string }
  | { kind: 'replay'; response: unknown }
  | { kind: 'reused' }
  | { kind: 'running' };

/** Keeps retry keys and first responses. */
export abstract class IdempotencyStoreBase {
  /** Marks the key as running, or reports what an earlier request with it left. */
  abstract begin(entry: IdempotencyEntryKey): Promise<Result<IdempotencyBegin, BaseError>>;

  /** Stores the response of a request that finished, for later replays. */
  abstract complete(
    entry: IdempotencyEntryKey,
    response: unknown,
  ): Promise<Result<void, BaseError>>;

  /**
   * Forgets a running key whose request failed, so a retry runs again.
   *
   * Only the marker `begin` set with this token is removed, never a later request's.
   */
  abstract release(entry: IdempotencyEntryKey, token: string): Promise<Result<void, BaseError>>;
}
