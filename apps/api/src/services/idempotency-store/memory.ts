/**
 * In-memory idempotency-key store for tests (`@aggregator-dpg/api`).
 */

import { randomUUID } from 'node:crypto';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import {
  IdempotencyStoreBase,
  type IdempotencyBegin,
  type IdempotencyEntryKey,
} from './interface.js';

interface Stored {
  bodyHash: string;
  done: boolean;
  response: unknown;
  token: string | null;
}

/** Keeps entries in a map; nothing expires. */
export class InMemoryIdempotencyStore extends IdempotencyStoreBase {
  protected readonly entries = new Map<string, Stored>();

  override async begin(entry: IdempotencyEntryKey): Promise<Result<IdempotencyBegin, BaseError>> {
    const id = entryId(entry);
    const stored = this.entries.get(id);
    if (!stored) {
      const token = randomUUID();
      this.entries.set(id, { bodyHash: entry.bodyHash, done: false, response: null, token });
      return ok({ kind: 'started', token });
    }
    return ok(verdict(stored, entry.bodyHash));
  }

  override async complete(
    entry: IdempotencyEntryKey,
    response: unknown,
  ): Promise<Result<void, BaseError>> {
    this.entries.set(entryId(entry), {
      bodyHash: entry.bodyHash,
      done: true,
      response,
      token: null,
    });
    return ok(undefined);
  }

  override async release(
    entry: IdempotencyEntryKey,
    token: string,
  ): Promise<Result<void, BaseError>> {
    const id = entryId(entry);
    if (this.entries.get(id)?.token === token) this.entries.delete(id);
    return ok(undefined);
  }
}

/** What a stored entry means for a request with the given body hash. */
export function verdict(
  stored: { bodyHash: string; done: boolean; response: unknown },
  bodyHash: string,
): IdempotencyBegin {
  if (stored.bodyHash !== bodyHash) return { kind: 'reused' };
  return stored.done ? { kind: 'replay', response: stored.response } : { kind: 'running' };
}

function entryId(entry: IdempotencyEntryKey): string {
  return JSON.stringify([entry.namespace, entry.scope, entry.key]);
}
