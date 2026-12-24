/**
 * Test fake of the idempotency-key store (`@aggregator-dpg/api`).
 */

import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import type { IdempotencyBegin, IdempotencyEntryKey } from './interface.js';
import { InMemoryIdempotencyStore } from './memory.js';

/** The in-memory store, with switches to make `begin` fail or give a set answer. */
export class IdempotencyStoreFake extends InMemoryIdempotencyStore {
  private beginFailure: BaseError | null = null;
  private beginAnswer: IdempotencyBegin | null = null;

  /** Makes every later `begin` answer with the verdict. */
  answerBegin(verdict: IdempotencyBegin): void {
    this.beginAnswer = verdict;
  }

  /** Makes every later `begin` fail with the error. */
  failBegin(error: BaseError): void {
    this.beginFailure = error;
  }

  override async begin(entry: IdempotencyEntryKey): Promise<Result<IdempotencyBegin, BaseError>> {
    if (this.beginFailure) return err(this.beginFailure);
    if (this.beginAnswer) return ok(this.beginAnswer);
    return super.begin(entry);
  }
}
