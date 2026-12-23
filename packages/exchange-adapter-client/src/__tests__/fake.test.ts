import { describe, expect, it } from 'vitest';
import type { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { EXCHANGE_ADAPTER_ERROR_CODES as CODES, ExchangeAdapterClientBase } from '../interface.js';
import {
  ExchangeAdapterClientFake,
  InMemoryExchangeAdapterClient,
  buildExchange,
  buildExchangePreview,
  buildHandshakeEvent,
  buildHandshakeRequest,
} from '../testing.js';

const CTX = { actor: 'admin@example.org' };

/** Unwraps a failed result for assertions. */
async function failure<T>(p: Promise<{ success: boolean; error?: unknown; value?: T }>) {
  const r = await p;
  expect(r.success).toBe(false);
  return r.error as UpstreamError;
}

describe('ExchangeAdapterClientFake', () => {
  it('is an ExchangeAdapterClientBase through the in-memory client', () => {
    const fake = new ExchangeAdapterClientFake();
    expect(fake).toBeInstanceOf(InMemoryExchangeAdapterClient);
    expect(fake).toBeInstanceOf(ExchangeAdapterClientBase);
  });

  it('lists seeded peers sorted by id and reads one', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' }), buildExchange({ id: 'a' })]);
    const list = await fake.listExchanges(CTX);
    expect(list.success && list.value.map((e) => e.id)).toEqual(['a', 'b']);
    const one = await fake.getExchange(CTX, 'b');
    expect(one.success && one.value.id).toBe('b');
  });

  it('answers 404 for an unknown peer', async () => {
    const fake = new ExchangeAdapterClientFake();
    const e = await failure(fake.getExchange(CTX, 'nope'));
    expect(e.code).toBe(CODES.REJECTED);
    expect(e.details).toMatchObject({ status: 404 });
  });

  it('previews a seeded domain and fails for an unknown one', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedPreviews([buildExchangePreview({ id: 'b.example.org' })]);
    const ok = await fake.previewExchange(CTX, { domain: 'b.example.org' });
    expect(ok.success).toBe(true);
    const e = await failure(fake.previewExchange(CTX, { domain: 'c.example.org' }));
    expect(e.code).toBe(CODES.PEER_FAILED);
  });

  it('connects once per peer, records the actor, and refuses a second pending request', async () => {
    const fake = new ExchangeAdapterClientFake();
    const input = { domain: 'b.example.org', schemaPacks: ['profile_1.0'], mappings: [] };
    const first = await fake.connectExchange(CTX, input);
    expect(first.success && first.value).toMatchObject({ direction: 'outgoing', state: 'pending' });
    const e = await failure(fake.connectExchange(CTX, input));
    expect(e.details).toMatchObject({ status: 409 });
    const events = await fake.listEvents(CTX, { exchangeId: 'b.example.org' });
    expect(events.success && events.value[0]).toMatchObject({
      action: 'connect',
      actor: 'admin@example.org',
    });
  });

  it('refuses a connect that asks for no pack', async () => {
    const fake = new ExchangeAdapterClientFake();
    const e = await failure(
      fake.connectExchange(CTX, { domain: 'b', schemaPacks: [], mappings: [] }),
    );
    expect(e.details).toMatchObject({ status: 400 });
  });

  it('filters requests by direction and state', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedRequests([
      buildHandshakeRequest({ requestId: 'a', direction: 'incoming', state: 'pending' }),
      buildHandshakeRequest({ requestId: 'b', direction: 'outgoing', state: 'pending' }),
      buildHandshakeRequest({ requestId: 'c', direction: 'incoming', state: 'granted' }),
    ]);
    const r = await fake.listRequests(CTX, { direction: 'incoming', state: 'pending' });
    expect(r.success && r.value.map((x) => x.requestId)).toEqual(['a']);
    const all = await fake.listRequests(CTX, {});
    expect(all.success && all.value).toHaveLength(3);
  });

  it('approves all packs asked for when none is named', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedRequests([buildHandshakeRequest({ schemaPacks: ['a', 'b'] })]);
    const r = await fake.approveRequest(CTX, 'req-seed-1', { schemaPacks: [] });
    expect(r.success && r.value).toMatchObject({ state: 'granted', grantedPacks: ['a', 'b'] });
  });

  it('approves some packs, and refuses one that was not asked for', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedRequests([buildHandshakeRequest({ schemaPacks: ['a', 'b'] })]);
    const bad = await failure(fake.approveRequest(CTX, 'req-seed-1', { schemaPacks: ['z'] }));
    expect(bad.details).toMatchObject({ status: 400 });
    const r = await fake.approveRequest(CTX, 'req-seed-1', { schemaPacks: ['b'] });
    expect(r.success && r.value.grantedPacks).toEqual(['b']);
    const again = await failure(fake.approveRequest(CTX, 'req-seed-1', { schemaPacks: [] }));
    expect(again.details).toMatchObject({ status: 409 });
  });

  it('rejects a pending incoming request and refuses an outgoing one', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedRequests([
      buildHandshakeRequest({ requestId: 'in' }),
      buildHandshakeRequest({ requestId: 'out', direction: 'outgoing' }),
    ]);
    const r = await fake.rejectRequest(CTX, 'in');
    expect(r.success && r.value).toMatchObject({ state: 'denied', grantedPacks: [] });
    const e = await failure(fake.rejectRequest(CTX, 'out'));
    expect(e.details).toMatchObject({ status: 409 });
    const missing = await failure(fake.rejectRequest(CTX, 'none'));
    expect(missing.details).toMatchObject({ status: 404 });
  });

  it('resends a request but not an expired one', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedRequests([
      buildHandshakeRequest({ requestId: 'ok' }),
      buildHandshakeRequest({ requestId: 'old', state: 'expired' }),
    ]);
    expect((await fake.resendRequest(CTX, 'ok')).success).toBe(true);
    const e = await failure(fake.resendRequest(CTX, 'old'));
    expect(e.details).toMatchObject({ status: 409 });
    const missing = await failure(fake.resendRequest(CTX, 'none'));
    expect(missing.details).toMatchObject({ status: 404 });
  });

  it('suspends, resumes, remaps and removes a peer, recording each event', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'x' })]);
    const s = await fake.suspendExchange(CTX, 'x');
    expect(s.success && s.value.status).toBe('suspended');
    const g = await fake.getExchange(CTX, 'x');
    expect(g.success && g.value.status).toBe('suspended');
    const r = await fake.resumeExchange(CTX, 'x');
    expect(r.success && r.value.status).toBe('active');
    const m = await fake.setMappings(CTX, 'x', {
      mappings: [{ schemaPack: 'a', mapTo: 'b' }],
    });
    expect(m.success && m.value.schemaMappings).toHaveLength(1);
    const d = await fake.removeExchange(CTX, 'x');
    expect(d.success && d.value.status).toBe('absent');
    const events = await fake.listEvents(CTX, {});
    expect(events.success && events.value.map((e) => e.action)).toEqual([
      'remove',
      'mappings',
      'resume',
      'suspend',
    ]);
    for (const call of ['suspendExchange', 'resumeExchange', 'setMappings', 'removeExchange']) {
      expect(fake.calls.some((c) => c.operation === call)).toBe(true);
    }
  });

  it('answers 404 for each peer action on an unknown peer', async () => {
    const fake = new ExchangeAdapterClientFake();
    for (const p of [
      fake.suspendExchange(CTX, 'n'),
      fake.resumeExchange(CTX, 'n'),
      fake.setMappings(CTX, 'n', { mappings: [] }),
      fake.removeExchange(CTX, 'n'),
    ]) {
      expect((await failure(p)).details).toMatchObject({ status: 404 });
    }
  });

  it('filters seeded events by exchange', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedEvents([
      buildHandshakeEvent({ exchangeId: 'a' }),
      buildHandshakeEvent({ exchangeId: 'b' }),
    ]);
    const r = await fake.listEvents(CTX, { exchangeId: 'a' });
    expect(r.success && r.value).toHaveLength(1);
  });

  it('records the call context and fails the next call on request', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.failNext();
    const e = await failure(fake.listExchanges({ actor: 'x@example.org', requestId: 'r1' }));
    expect(e.code).toBe(CODES.UNREACHABLE);
    expect(fake.calls).toEqual([
      { operation: 'listExchanges', ctx: { actor: 'x@example.org', requestId: 'r1' } },
    ]);
    expect((await fake.listExchanges(CTX)).success).toBe(true);
  });

  it('fails every method once when asked to', async () => {
    const fake = new ExchangeAdapterClientFake();
    const methods: (() => Promise<{ success: boolean }>)[] = [
      () => fake.listExchanges(CTX),
      () => fake.getExchange(CTX, 'x'),
      () => fake.previewExchange(CTX, { domain: 'x' }),
      () => fake.connectExchange(CTX, { domain: 'x', schemaPacks: ['a'], mappings: [] }),
      () => fake.listRequests(CTX, {}),
      () => fake.approveRequest(CTX, 'x', { schemaPacks: [] }),
      () => fake.rejectRequest(CTX, 'x'),
      () => fake.resendRequest(CTX, 'x'),
      () => fake.suspendExchange(CTX, 'x'),
      () => fake.resumeExchange(CTX, 'x'),
      () => fake.setMappings(CTX, 'x', { mappings: [] }),
      () => fake.removeExchange(CTX, 'x'),
      () => fake.listEvents(CTX, {}),
    ];
    for (const call of methods) {
      fake.failNext();
      expect((await call()).success).toBe(false);
    }
  });
});
