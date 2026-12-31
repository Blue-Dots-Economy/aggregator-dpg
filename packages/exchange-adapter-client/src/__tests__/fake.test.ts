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
  buildMappingContent,
  buildSchemaField,
  buildSchemaView,
  buildSelfView,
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

  it('connects, records the actor, and refuses the same packs while pending', async () => {
    const fake = new ExchangeAdapterClientFake();
    const input = { domain: 'b.example.org', schemaPacks: ['profile_1.0'], mappings: [] };
    const first = await fake.connectExchange(CTX, input);
    expect(first.success && first.value).toMatchObject({ direction: 'outgoing', state: 'pending' });
    const e = await failure(fake.connectExchange(CTX, input));
    expect(e.details).toMatchObject({
      status: 409,
      adapterCode: 'REQUEST_PENDING',
      packs: ['profile_1.0'],
    });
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
    const again = await failure(fake.rejectRequest(CTX, 'in'));
    expect(again.details).toMatchObject({ status: 409, adapterCode: 'NOT_PENDING' });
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

  it('starts a sync of an active peer we copy from, recording it', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'x', source: ['p1'] })]);
    const s = await fake.syncExchange(CTX, 'x');
    expect(s.success && s.value.status).toBe('started');
    const events = await fake.listEvents(CTX, {});
    expect(events.success && events.value.map((e) => e.action)).toEqual(['sync']);
  });

  it('refuses a sync of an unknown, suspended or giver-only peer', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([
      buildExchange({ id: 'off', status: 'suspended', source: ['p1'] }),
      buildExchange({ id: 'giver', source: [] }),
    ]);
    expect((await failure(fake.syncExchange(CTX, 'n'))).details).toMatchObject({ status: 404 });
    expect((await failure(fake.syncExchange(CTX, 'off'))).details).toMatchObject({ status: 409 });
    expect((await failure(fake.syncExchange(CTX, 'giver'))).details).toMatchObject({ status: 409 });
  });

  it('resumes a paused pack, recording it, and refuses one that is not paused', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([
      buildExchange({
        id: 'x',
        source: ['p1', 'p2'],
        schemaChecks: [
          {
            schemaPack: 'p1',
            state: 'paused',
            reason: 'failures',
            seen: 10,
            failed: 2,
            checkedAt: 't',
          },
          { schemaPack: 'p2', state: 'ok', checkedAt: 't' },
        ],
      }),
    ]);
    const r = await fake.resumePack(CTX, 'x', 'p1');
    expect(r.success && r.value.schemaChecks?.map((c) => c.state)).toEqual(['ok', 'ok']);
    const events = await fake.listEvents(CTX, {});
    expect(events.success && events.value[0]).toMatchObject({
      action: 'sync_resumed',
      schemaPacks: ['p1'],
    });
    expect((await failure(fake.resumePack(CTX, 'x', 'p2'))).details).toMatchObject({ status: 409 });
    expect((await failure(fake.resumePack(CTX, 'n', 'p1'))).details).toMatchObject({ status: 404 });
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

  it('publishes this exchange: registers, bumps the revision, defaults the TTL, records the actor', async () => {
    const fake = new ExchangeAdapterClientFake();
    const before = await fake.getSelf(CTX);
    expect(before.success && before.value).toMatchObject({ registered: false, published: false });
    const first = await fake.publishSelf(CTX, {});
    expect(first.success && first.value).toMatchObject({
      registered: true,
      published: true,
      revision: 1,
      projectionTtl: 7200,
    });
    const second = await fake.publishSelf(CTX, { projectionTtl: 60 });
    expect(second.success && second.value).toMatchObject({ revision: 2, projectionTtl: 60 });
    const events = await fake.listEvents(CTX, { exchangeId: 'exchange-a.example.org' });
    expect(events.success && events.value[0]).toMatchObject({
      action: 'publish',
      actor: 'admin@example.org',
    });
  });

  it('refuses a negative TTL and answers 404 when publishing is not configured', async () => {
    const fake = new ExchangeAdapterClientFake();
    const bad = await failure(fake.publishSelf(CTX, { projectionTtl: -1 }));
    expect(bad.details).toMatchObject({ status: 400 });
    fake.seedSelf(null);
    expect((await failure(fake.getSelf(CTX))).details).toMatchObject({ status: 404 });
    expect((await failure(fake.publishSelf(CTX, {}))).details).toMatchObject({ status: 404 });
    fake.seedSelf(buildSelfView({ id: 'x', registered: true }));
    const r = await fake.getSelf(CTX);
    expect(r.success && r.value.id).toBe('x');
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
      () => fake.getSelf(CTX),
      () => fake.publishSelf(CTX, {}),
      () => fake.getMapping(CTX, 'x', { schemaPack: 'p' }),
      () => fake.getRequestMapping(CTX, 'r', { schemaPack: 'p' }),
      () => fake.checkMapping(CTX, { content: '{}' }),
      () => fake.testMapping(CTX, { exchangeId: 'x', schemaPack: 'p', mapTo: 'q', content: '{}' }),
      () => fake.getSchema(CTX, { pack: 'p' }),
    ];
    for (const call of methods) {
      fake.failNext();
      expect((await call()).success).toBe(false);
    }
  });
});

describe('ExchangeAdapterClientFake mappings and schemas', () => {
  const PACK = 'https://b.example.org/schemas/n/d/profile_1.0/attributes.yaml';
  const OWN = 'https://a.example.org/schemas/n/d/profile_2.0/attributes.yaml';

  it('checks JSON text and passes other text as YAML', async () => {
    const fake = new ExchangeAdapterClientFake();
    const bad = await fake.checkMapping(CTX, { content: '{"a":' });
    expect(bad.success && bad.value).toMatchObject({ valid: false, format: 'json' });
    expect(bad.success && bad.value.errors[0]?.line).toBe(1);
    const yaml = await fake.checkMapping(CTX, { content: 'required: []' });
    expect(yaml.success && yaml.value).toEqual({ valid: true, format: 'yaml', errors: [] });
    const json = await fake.checkMapping(CTX, { content: '{"a":1}' });
    expect(json.success && json.value.format).toBe('json');
  });

  it('saves content on set-mappings, answers with a URL, and reads it back', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    const r = await fake.setMappings(CTX, 'b', {
      mappings: [
        { schemaPack: PACK, mapTo: OWN, content: '{"request":"$"}' },
        { schemaPack: 'other', mapTo: OWN, mapping: 'https://x.example/m.json' },
      ],
    });
    const url = r.success ? r.value.schemaMappings[0]?.mapping : undefined;
    expect(url).toMatch(/^https:\/\/.*\/mappings\/b\/.+\.json$/);
    expect(r.success && r.value.schemaMappings[0]).not.toHaveProperty('content');
    expect(r.success && r.value.schemaMappings[1]?.mapping).toBe('https://x.example/m.json');
    const got = await fake.getMapping(CTX, 'b', { schemaPack: PACK });
    expect(got.success && got.value).toMatchObject({ content: '{"request":"$"}', url });
  });

  it('reads the saved mapping of a pack on a pending request, else 404', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    fake.seedRequests([
      buildHandshakeRequest({
        requestId: 'r',
        peer: 'b',
        direction: 'outgoing',
        schemaPacks: [PACK],
      }),
    ]);
    expect((await fake.getRequestMapping(CTX, 'r', { schemaPack: PACK })).success).toBe(false);
    const put = await fake.setRequestMappings(CTX, 'r', {
      mappings: [{ schemaPack: PACK, mapTo: OWN, content: '{"request":"$"}' }],
    });
    expect(put.success).toBe(true);
    const got = await fake.getRequestMapping(CTX, 'r', { schemaPack: PACK });
    expect(got.success && got.value).toMatchObject({ content: '{"request":"$"}', format: 'json' });
    const e = await failure(fake.getRequestMapping(CTX, 'nope', { schemaPack: PACK }));
    expect(e.details).toMatchObject({ status: 404 });
  });

  it('refuses content that does not check with 400 MAPPING_INVALID and its errors', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    const e = await failure(
      fake.setMappings(CTX, 'b', { mappings: [{ schemaPack: PACK, mapTo: OWN, content: '{' }] }),
    );
    expect(e.details).toMatchObject({ status: 400, adapterCode: 'MAPPING_INVALID' });
    expect(Array.isArray(e.details?.errors)).toBe(true);
    const c = await failure(
      fake.connectExchange(CTX, {
        domain: 'c',
        schemaPacks: [PACK],
        mappings: [{ schemaPack: PACK, mapTo: OWN, content: '{' }],
      }),
    );
    expect(c.details).toMatchObject({ adapterCode: 'MAPPING_INVALID' });
  });

  it('saves content sent with connect', async () => {
    const fake = new ExchangeAdapterClientFake();
    const r = await fake.connectExchange(CTX, {
      domain: 'c',
      schemaPacks: [PACK],
      mappings: [{ schemaPack: PACK, mapTo: OWN, content: 'a: 1' }],
    });
    expect(r.success && r.value.mappings[0]?.mapping).toMatch(/\.yaml$/);
  });

  it('answers 404 for a pack with no mapping and for an unknown peer', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    expect((await failure(fake.getMapping(CTX, 'b', { schemaPack: PACK }))).details?.status).toBe(
      404,
    );
    expect((await failure(fake.getMapping(CTX, 'zz', { schemaPack: PACK }))).details?.status).toBe(
      404,
    );
    fake.seedMappings('b', [buildMappingContent({ schemaPack: PACK })]);
    expect((await fake.getMapping(CTX, 'b', { schemaPack: PACK })).success).toBe(true);
  });

  it('tests on a pasted sample, on live access, and answers 409 NO_SAMPLE without either', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    const base = { exchangeId: 'b', schemaPack: PACK, mapTo: OWN, content: '{"a":1}' };

    const none = await failure(fake.testMapping(CTX, base));
    expect(none.details).toMatchObject({ status: 409, adapterCode: 'NO_SAMPLE' });

    const sample = await fake.testMapping(CTX, { ...base, sample: { id: 7 } });
    expect(sample.success && sample.value).toMatchObject({ source: 'sample', input: { id: 7 } });

    fake.seedLiveAccess('b', PACK);
    const live = await fake.testMapping(CTX, base);
    expect(live.success && live.value.source).toBe('live');
  });

  it('refuses to test an unchecked mapping or an unknown peer', async () => {
    const fake = new ExchangeAdapterClientFake();
    const noPeer = await failure(
      fake.testMapping(CTX, { exchangeId: 'zz', schemaPack: PACK, mapTo: OWN, content: '{}' }),
    );
    expect(noPeer.details?.status).toBe(404);
    fake.seedExchanges([buildExchange({ id: 'b' })]);
    const bad = await failure(
      fake.testMapping(CTX, { exchangeId: 'b', schemaPack: PACK, mapTo: OWN, content: '{' }),
    );
    expect(bad.details).toMatchObject({ adapterCode: 'MAPPING_INVALID' });
  });

  it('reads a seeded schema and answers 404 for another pack', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedSchemas([
      buildSchemaView({ pack: OWN, fields: [buildSchemaField({ name: 'age', required: false })] }),
    ]);
    const r = await fake.getSchema(CTX, { pack: OWN });
    expect(r.success && r.value.fields[0]?.name).toBe('age');
    expect((await failure(fake.getSchema(CTX, { pack: 'x' }))).details?.status).toBe(404);
  });

  it('refuses packs already granted, and any new request while one is pending', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedExchanges([buildExchange({ id: 'b', source: ['p1'] })]);
    const granted = await failure(
      fake.connectExchange(CTX, { domain: 'b', schemaPacks: ['p1', 'p2'], mappings: [] }),
    );
    expect(granted.details).toMatchObject({ adapterCode: 'PACKS_ALREADY_GRANTED', packs: ['p1'] });
    const fresh = await fake.connectExchange(CTX, {
      domain: 'b',
      schemaPacks: ['p2'],
      mappings: [],
    });
    expect(fresh.success).toBe(true);
    const more = await failure(
      fake.connectExchange(CTX, { domain: 'b', schemaPacks: ['p3'], mappings: [] }),
    );
    expect(more.details).toMatchObject({ adapterCode: 'REQUEST_PENDING', packs: ['p2'] });
  });

  it('answers the preview with the current connection', async () => {
    const fake = new ExchangeAdapterClientFake();
    fake.seedPreviews([buildExchangePreview({ id: 'b' })]);
    const none = await fake.previewExchange(CTX, { domain: 'b' });
    expect(none.success && none.value.connection).toEqual({
      status: 'none',
      grantedPacks: [],
      pendingPacks: [],
    });
    const sent = await fake.connectExchange(CTX, {
      domain: 'b',
      schemaPacks: ['p2'],
      mappings: [],
    });
    const pending = await fake.previewExchange(CTX, { domain: 'b' });
    expect(pending.success && pending.value.connection).toEqual({
      status: 'none',
      grantedPacks: [],
      pendingRequestId: sent.success ? sent.value.requestId : '',
      pendingPacks: ['p2'],
    });
    fake.seedExchanges([buildExchange({ id: 'b', status: 'suspended', source: ['p1'] })]);
    const suspended = await fake.previewExchange(CTX, { domain: 'b' });
    expect(suspended.success && suspended.value.connection).toMatchObject({
      status: 'suspended',
      grantedPacks: ['p1'],
      pendingPacks: ['p2'],
    });
  });

  it('changes the mappings of a pending outgoing request and refuses any other', async () => {
    const fake = new ExchangeAdapterClientFake();
    const sent = await fake.connectExchange(CTX, {
      domain: 'b',
      schemaPacks: ['p1'],
      mappings: [],
    });
    const id = sent.success ? sent.value.requestId : '';
    const r = await fake.setRequestMappings(CTX, id, {
      mappings: [{ schemaPack: 'p1', mapTo: 'q1', content: '{"a":1}' }],
    });
    expect(r.success && r.value.mappings[0]).toMatchObject({ schemaPack: 'p1', mapTo: 'q1' });
    expect(r.success && r.value.mappings[0]?.mapping).toContain('/mappings/b/');
    const bad = await failure(
      fake.setRequestMappings(CTX, id, {
        mappings: [{ schemaPack: 'p1', mapTo: 'q1', content: '{' }],
      }),
    );
    expect(bad.details).toMatchObject({ adapterCode: 'MAPPING_INVALID' });
    fake.seedRequests([buildHandshakeRequest({ requestId: 'in', direction: 'incoming' })]);
    expect(
      (await failure(fake.setRequestMappings(CTX, 'in', { mappings: [] }))).details,
    ).toMatchObject({
      status: 409,
      adapterCode: 'NOT_PENDING',
    });
    expect(
      (await failure(fake.setRequestMappings(CTX, 'zz', { mappings: [] }))).details?.status,
    ).toBe(404);
    const events = await fake.listEvents(CTX, { exchangeId: 'b' });
    expect(events.success && events.value[0]).toMatchObject({ action: 'mappings', requestId: id });
  });

  it('withdraws a pending outgoing request once, and lets its packs be asked for again', async () => {
    const fake = new ExchangeAdapterClientFake();
    const sent = await fake.connectExchange(CTX, {
      domain: 'b',
      schemaPacks: ['p1'],
      mappings: [],
    });
    const id = sent.success ? sent.value.requestId : '';
    const w = await fake.withdrawRequest(CTX, id);
    expect(w.success && w.value).toMatchObject({ state: 'withdrawn' });
    expect(w.success && w.value.deliveredAt).toBeDefined();
    const again = await failure(fake.withdrawRequest(CTX, id));
    expect(again.details).toMatchObject({ status: 409, adapterCode: 'NOT_PENDING' });
    expect((await failure(fake.withdrawRequest(CTX, 'zz'))).details?.status).toBe(404);
    const events = await fake.listEvents(CTX, { exchangeId: 'b' });
    expect(events.success && events.value[0]).toMatchObject({ action: 'withdraw', requestId: id });
    const fresh = await fake.connectExchange(CTX, {
      domain: 'b',
      schemaPacks: ['p1'],
      mappings: [],
    });
    expect(fresh.success).toBe(true);
  });
});
