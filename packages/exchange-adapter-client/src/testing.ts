/**
 * Testing fake for ExchangeAdapterClientBase, in the exchange-adapter-client package.
 *
 * Other packages import this fake from `@aggregator-dpg/exchange-adapter-client/testing`,
 * not from `./memory`. `seed*()` inserts peers, requests and previews without calling the
 * client methods; the `build*()` helpers return valid entities with fixed defaults.
 */

import { InMemoryExchangeAdapterClient } from './memory.js';
import type { Exchange, ExchangePreview, HandshakeEvent, HandshakeRequest } from './interface.js';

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
