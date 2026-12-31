/**
 * Testing fake for ExchangeAdapterClientBase, in the exchange-adapter-client package.
 *
 * Other packages import this fake from `@aggregator-dpg/exchange-adapter-client/testing`,
 * not from `./memory`. `seed*()` inserts peers, requests and previews without calling the
 * client methods; the `build*()` helpers return valid entities with fixed defaults.
 */

import { InMemoryExchangeAdapterClient } from './memory.js';
import type {
  Exchange,
  ExchangePreview,
  HandshakeEvent,
  HandshakeRequest,
  MappingContent,
  SchemaField,
  SchemaView,
  SelfView,
} from './interface.js';

export { InMemoryExchangeAdapterClient };
export type { RecordedCall } from './memory.js';

/** In-memory client with `seed*()` helpers for tests. */
export class ExchangeAdapterClientFake extends InMemoryExchangeAdapterClient {
  /** Inserts peers, replacing any with the same id. */
  seedExchanges(items: Exchange[]): void {
    for (const e of items) this.exchanges.set(e.id, e);
  }

  /** Inserts requests, replacing any with the same id. */
  seedRequests(items: HandshakeRequest[]): void {
    for (const r of items) this.requests.set(r.requestId, r);
  }

  /** Makes `previewExchange` succeed for the preview's `id` as the domain. */
  seedPreviews(items: ExchangePreview[]): void {
    for (const p of items) this.previews.set(p.id, p);
  }

  /** Sets this exchange's own state; `null` makes `getSelf` and `publishSelf` answer 404 as when publishing is not configured. */
  seedSelf(value: SelfView | null): void {
    this.self = value;
  }

  /** Saves mapping texts, replacing any for the same peer and pack. */
  seedMappings(peerId: string, items: MappingContent[]): void {
    for (const m of items) this.mappingTexts.set(`${peerId} ${m.schemaPack}`, m);
  }

  /** Lets `testMapping` read a live record of the peer's pack, so it needs no sample. */
  seedLiveAccess(peerId: string, schemaPack: string): void {
    this.liveAccess.add(`${peerId} ${schemaPack}`);
  }

  /** Makes `getSchema` answer for each view's `pack`. */
  seedSchemas(items: SchemaView[]): void {
    for (const v of items) this.schemas.set(v.pack, v);
  }

  /** Inserts events, newest first as given. */
  seedEvents(items: HandshakeEvent[]): void {
    this.events = [...items, ...this.events];
  }
}

/** A valid peer with fixed defaults. */
export function buildExchange(overrides: Partial<Exchange> = {}): Exchange {
  return {
    id: 'exchange-b.example.org',
    name: 'Exchange B',
    status: 'active',
    source: [],
    requester: [],
    schemaMappings: [],
    ...overrides,
  };
}

/** A valid preview with fixed defaults. */
export function buildExchangePreview(overrides: Partial<ExchangePreview> = {}): ExchangePreview {
  return {
    id: 'exchange-b.example.org',
    name: 'Exchange B',
    operator: 'Operator B',
    status: 'Active',
    revision: 1,
    keyFingerprint: 'sha256:aa',
    schemaPacks: ['profile_1.0'],
    ageGatedDomains: [],
    operatingProfile: [],
    ownSchemas: [],
    connection: { status: 'none', grantedPacks: [], pendingPacks: [] },
    ...overrides,
  };
}

/** A valid, not yet registered view of this exchange. */
export function buildSelfView(overrides: Partial<SelfView> = {}): SelfView {
  return {
    id: 'exchange-a.example.org',
    name: 'Exchange A',
    registered: false,
    published: false,
    schemaPacks: [],
    ...overrides,
  };
}

/** A valid pending incoming request with fixed defaults. */
export function buildHandshakeRequest(overrides: Partial<HandshakeRequest> = {}): HandshakeRequest {
  return {
    requestId: 'req-seed-1',
    peer: 'exchange-b.example.org',
    direction: 'incoming',
    state: 'pending',
    schemaPacks: ['profile_1.0'],
    grantedPacks: [],
    mappings: [],
    issuedAt: '2026-01-01T00:00:00Z',
    expiresAt: '2026-01-08T00:00:00Z',
    ...overrides,
  };
}

/** A valid event with fixed defaults. */
export function buildHandshakeEvent(overrides: Partial<HandshakeEvent> = {}): HandshakeEvent {
  return {
    exchangeId: 'exchange-b.example.org',
    action: 'connect',
    actor: 'admin@example.org',
    result: 'ok',
    time: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

/** A valid mapping text with fixed defaults. */
export function buildMappingContent(overrides: Partial<MappingContent> = {}): MappingContent {
  return {
    schemaPack: 'https://b.example.org/schemas/n/d/profile_1.0/attributes.yaml',
    mapTo: 'https://a.example.org/schemas/n/d/profile_2.0/attributes.yaml',
    url: 'https://a.example.org/mappings/b.example.org/profile_1.0-20260101T000000.json',
    format: 'json',
    content: '{"request":"$"}',
    ...overrides,
  };
}

/** A valid field of a schema pack. */
export function buildSchemaField(overrides: Partial<SchemaField> = {}): SchemaField {
  return {
    name: 'name',
    title: 'Name',
    type: 'string',
    required: true,
    private: false,
    ...overrides,
  };
}

/** A valid schema view with fixed defaults. */
export function buildSchemaView(overrides: Partial<SchemaView> = {}): SchemaView {
  return {
    pack: 'https://a.example.org/schemas/n/d/profile_1.0/attributes.yaml',
    title: 'Profile',
    fields: [buildSchemaField()],
    ...overrides,
  };
}
