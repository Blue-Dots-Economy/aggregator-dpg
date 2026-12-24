import { describe, it, expect } from 'vitest';
import { InMemoryIdempotencyStore } from '../memory.js';

const ENTRY = { namespace: 'verify', scope: 'user-1', key: 'k-1', bodyHash: 'b-1' };

describe('InMemoryIdempotencyStore', () => {
  it('starts, runs, replays and reports a reused key', async () => {
    const store = new InMemoryIdempotencyStore();
    const begun = await store.begin(ENTRY);
    const token = begun.success && begun.value.kind === 'started' ? begun.value.token : '';
    expect(token).not.toBe('');
    expect(await store.begin(ENTRY)).toEqual({ success: true, value: { kind: 'running' } });
    await store.complete(ENTRY, { ok: 1 });
    expect(await store.begin(ENTRY)).toEqual({
      success: true,
      value: { kind: 'replay', response: { ok: 1 } },
    });
    expect(await store.begin({ ...ENTRY, bodyHash: 'b-2' })).toEqual({
      success: true,
      value: { kind: 'reused' },
    });
    await store.release(ENTRY, 'other-token');
    expect(await store.begin(ENTRY)).toMatchObject({ success: true, value: { kind: 'replay' } });
  });
});
