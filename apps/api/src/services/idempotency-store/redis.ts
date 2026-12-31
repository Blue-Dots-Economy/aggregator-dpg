/**
 * Redis idempotency-key store (`@aggregator-dpg/api`).
 *
 * Key shape: `idem:{namespace}:{scope}:{sha256(key)}` → JSON `{ bodyHash, done, response }`.
 */

import { createHash, randomUUID } from 'node:crypto';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import {
  UpstreamError,
  errorMessage,
  type BaseError,
} from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  IDEMPOTENCY_RESPONSE_TTL_SECONDS,
  IDEMPOTENCY_RUNNING_TTL_SECONDS,
  IdempotencyStoreBase,
  type IdempotencyBegin,
  type IdempotencyEntryKey,
} from './interface.js';
import { verdict } from './memory.js';
import { awaitReady } from '../rate-limiter/index.js';

/** Deletes the key only while it still holds the given running marker. */
const RELEASE_SCRIPT =
  "if redis.call('get', KEYS[1]) == ARGV[1] then return redis.call('del', KEYS[1]) else return 0 end";

const StoredSchema = z.object({
  bodyHash: z.string(),
  done: z.boolean(),
  response: z.unknown(),
});

/** Keeps entries in Redis, a running marker briefly and a finished response for a day. */
export class RedisIdempotencyStore extends IdempotencyStoreBase {
  constructor(private readonly redis: () => Redis) {
    super();
  }

  override async begin(entry: IdempotencyEntryKey): Promise<Result<IdempotencyBegin, BaseError>> {
    try {
      await awaitReady(this.redis());
      const id = redisKey(entry);
      const token = randomUUID();
      const set = await this.redis().set(
        id,
        runningMarker(entry, token),
        'EX',
        IDEMPOTENCY_RUNNING_TTL_SECONDS,
        'NX',
      );
      if (set === 'OK') return ok({ kind: 'started', token });
      const raw = await this.redis().get(id);
      if (raw === null) return ok({ kind: 'running' });
      const stored = StoredSchema.safeParse(JSON.parse(raw));
      if (!stored.success) return err(storeError('begin', 'stored entry has an unexpected shape'));
      return ok(verdict(stored.data, entry.bodyHash));
    } catch (e) {
      return err(storeError('begin', errorMessage(e)));
    }
  }

  override async complete(
    entry: IdempotencyEntryKey,
    response: unknown,
  ): Promise<Result<void, BaseError>> {
    try {
      const done = JSON.stringify({ bodyHash: entry.bodyHash, done: true, response });
      await this.redis().set(redisKey(entry), done, 'EX', IDEMPOTENCY_RESPONSE_TTL_SECONDS);
      return ok(undefined);
    } catch (e) {
      return err(storeError('complete', errorMessage(e)));
    }
  }

  override async release(
    entry: IdempotencyEntryKey,
    token: string,
  ): Promise<Result<void, BaseError>> {
    try {
      await this.redis().eval(RELEASE_SCRIPT, 1, redisKey(entry), runningMarker(entry, token));
      return ok(undefined);
    } catch (e) {
      return err(storeError('release', errorMessage(e)));
    }
  }
}

/** The running marker `begin` stores; the token tells one request's marker from a later one's. */
function runningMarker(entry: IdempotencyEntryKey, token: string): string {
  return JSON.stringify({ bodyHash: entry.bodyHash, done: false, response: null, token });
}

/** The caller's key is hashed, so a key of any length or character makes a safe Redis key. */
function redisKey(entry: IdempotencyEntryKey): string {
  const key = createHash('sha256').update(entry.key).digest('base64url');
  return `idem:${entry.namespace}:${entry.scope}:${key}`;
}

function storeError(step: string, message: string): UpstreamError {
  return new UpstreamError(`idempotency store ${step} failed: ${message}`, {
    code: 'IDEMPOTENCY_STORE_UNAVAILABLE',
  });
}
