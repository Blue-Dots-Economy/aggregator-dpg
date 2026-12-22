/**
 * Redis implementation of {@link JobTokenStoreBase}. Values are sealed with
 * AES-256-GCM before they reach Redis.
 *
 * @module @aggregator-dpg/queue/job-token/redis
 */

import { UpstreamError, type BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import { JobTokenStoreBase, openJobToken, sealJobToken, type JobToken } from './job-token.js';

/** The Redis commands the store uses; an ioredis client satisfies it. */
export interface JobTokenRedis {
  set(key: string, value: string, mode: 'EX', ttlSeconds: number): Promise<unknown>;
  set(
    key: string,
    value: string,
    mode: 'EX',
    ttlSeconds: number,
    condition: 'XX',
  ): Promise<unknown>;
  get(key: string): Promise<string | null>;
  del(key: string): Promise<number>;
}

/** Job-token store on Redis. */
export class RedisJobTokenStore extends JobTokenStoreBase {
  constructor(
    private readonly redis: JobTokenRedis,
    private readonly key: Buffer,
  ) {
    super();
  }

  override async put(
    key: string,
    token: JobToken,
    ttlSeconds: number,
  ): Promise<Result<void, BaseError>> {
    try {
      await this.redis.set(key, sealJobToken(token, this.key, key), 'EX', ttlSeconds);
      return ok(undefined);
    } catch (e) {
      return err(unavailable('put', e));
    }
  }

  override async replace(
    key: string,
    token: JobToken,
    ttlSeconds: number,
  ): Promise<Result<boolean, BaseError>> {
    try {
      // XX: only when the key exists, so a token is never revived after its job.
      const reply = await this.redis.set(
        key,
        sealJobToken(token, this.key, key),
        'EX',
        ttlSeconds,
        'XX',
      );
      return ok(reply !== null);
    } catch (e) {
      return err(unavailable('replace', e));
    }
  }

  override async get(key: string): Promise<Result<JobToken | null, BaseError>> {
    let sealed: string | null;
    try {
      sealed = await this.redis.get(key);
    } catch (e) {
      return err(unavailable('get', e));
    }
    if (sealed === null) return ok(null);
    return openJobToken(sealed, this.key, key);
  }

  override async delete(key: string): Promise<Result<void, BaseError>> {
    try {
      await this.redis.del(key);
      return ok(undefined);
    } catch (e) {
      return err(unavailable('delete', e));
    }
  }
}

/** A Redis failure, as `JOB_TOKEN_STORE_UNAVAILABLE`. */
function unavailable(op: string, cause: unknown): UpstreamError {
  return new UpstreamError(`job token store ${op} failed`, {
    code: 'JOB_TOKEN_STORE_UNAVAILABLE',
    cause,
  });
}
