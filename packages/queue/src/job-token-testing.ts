/**
 * In-memory {@link JobTokenStoreBase} for tests. No encryption, no TTL.
 *
 * @module @aggregator-dpg/queue/job-token/testing
 */

import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import { JobTokenStoreBase, type JobToken } from './job-token.js';

/** Map-backed job-token store. `tokens` is public so tests can inspect it. */
export class InMemoryJobTokenStore extends JobTokenStoreBase {
  readonly tokens = new Map<string, JobToken>();
  /** The TTL each key was last stored with. */
  readonly ttls = new Map<string, number>();
  private putFailure: BaseError | null = null;

  /** Makes the next `put` fail with `error`. */
  failNextPut(error: BaseError): void {
    this.putFailure = error;
  }

  override async put(
    key: string,
    token: JobToken,
    ttlSeconds: number,
  ): Promise<Result<void, BaseError>> {
    if (this.putFailure) {
      const error = this.putFailure;
      this.putFailure = null;
      return err(error);
    }
    this.tokens.set(key, token);
    this.ttls.set(key, ttlSeconds);
    return ok(undefined);
  }

  override async replace(
    key: string,
    token: JobToken,
    ttlSeconds: number,
  ): Promise<Result<boolean, BaseError>> {
    if (!this.tokens.has(key)) return ok(false);
    const put = await this.put(key, token, ttlSeconds);
    return put.success ? ok(true) : put;
  }

  override async get(key: string): Promise<Result<JobToken | null, BaseError>> {
    return ok(this.tokens.get(key) ?? null);
  }

  override async delete(key: string): Promise<Result<void, BaseError>> {
    this.tokens.delete(key);
    return ok(undefined);
  }
}
