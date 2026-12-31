/**
 * In-memory Exchange Adapter client, in the exchange-adapter-client package.
 *
 * Keeps peers, requests and events in Maps and applies the Adapter's rules in
 * a reduced form: one pending outgoing request per peer, approve and reject
 * only for pending incoming requests, and one event per action with the actor
 * from the call context. Use it in this package's tests. Other packages use
 * the fake from `./testing`.
 */

import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';

import {
  EXCHANGE_ADAPTER_ERROR_CODES,
  ExchangeAdapterClientBase,
  type ApproveRequestBody,
  type CheckMappingRequest,
  type CheckMappingResponse,
  type ConnectExchangeRequest,
  type Connection,
  type EventFilter,
  type Exchange,
  type ExchangeCallContext,
  type ExchangePreview,
  type ExchangeResult,
  type HandshakeEvent,
  type HandshakeRequest,
  type Mapping,
  type MappingContent,
  type MappingError,
  type MappingInput,
  type MappingQuery,
  type PreviewExchangeRequest,
  type PublishSelfRequest,
  type RemoveExchangeResponse,
  type RequestFilter,
  type ResumeExchangeResponse,
  type SchemaQuery,
  type SchemaView,
  type SelfView,
  type SetMappingsRequest,
  type SuspendExchangeResponse,
  type SyncExchangeResponse,
  type TestMappingRequest,
  type TestMappingResponse,
} from './interface.js';

/** One call the in-memory client received. */
export interface RecordedCall {
  operation: string;
  ctx: ExchangeCallContext;
}

/** An error the Adapter would answer with, as the client reports it. */
function rejected(status: number, adapterCode: string, message: string): UpstreamError {
  return new UpstreamError(message, {
    code: EXCHANGE_ADAPTER_ERROR_CODES.REJECTED,
    details: { status, adapterCode },
  });
}

/** An error the Adapter answers with when a connect names packs already granted or pending. */
function packsRefused(adapterCode: string, message: string, packs: string[]): UpstreamError {
  return new UpstreamError(message, {
    code: EXCHANGE_ADAPTER_ERROR_CODES.REJECTED,
    details: { status: 409, adapterCode, packs },
  });
}

/** The Adapter's default projection TTL in seconds. */
const DEFAULT_PROJECTION_TTL = 7200;

/** The Adapter's answer when publishing is not configured. */
function notConfigured(): UpstreamError {
  return rejected(404, 'NOT_FOUND', 'publishing is not configured');
}

/**
 * The in-memory client's reduced mapping check: text that starts like JSON must
 * parse as JSON. Anything else counts as YAML and passes.
 */
function checkContent(content: string): CheckMappingResponse {
  if (!content.trimStart().startsWith('{')) return { valid: true, format: 'yaml', errors: [] };
  try {
    JSON.parse(content);
    return { valid: true, format: 'json', errors: [] };
  } catch (e) {
    const errors: MappingError[] = [
      { message: e instanceof Error ? e.message : String(e), line: 1 },
    ];
    return { valid: false, format: 'json', errors };
  }
}

/** Orders pack URLs as text. */
const byText = (a: string, b: string): number => a.localeCompare(b);

export class InMemoryExchangeAdapterClient extends ExchangeAdapterClientBase {
  protected readonly exchanges = new Map<string, Exchange>();
  protected readonly requests = new Map<string, HandshakeRequest>();
  protected readonly previews = new Map<string, ExchangePreview>();
  protected events: HandshakeEvent[] = [];
  /** Saved mapping text per `<peer id> <pack>`. */
  protected readonly mappingTexts = new Map<string, MappingContent>();
  /** Packs a peer lets this exchange read live, as `<peer id> <pack>`. */
  protected readonly liveAccess = new Set<string>();
  /** This exchange's own schemas by pack URL. */
  protected readonly schemas = new Map<string, SchemaView>();
  private nextMapping = 1;
  /** This exchange's own state; `null` models an Adapter with publishing not configured. */
  protected self: SelfView | null = {
    id: 'exchange-a.example.org',
    name: 'Exchange A',
    registered: false,
    published: false,
    schemaPacks: [],
  };
  /** Every call received, in order. */
  readonly calls: RecordedCall[] = [];
  private failure: UpstreamError | null = null;
  private nextRequest = 1;

  /** Makes the next call fail with `error`. */
  failNext(
    error: UpstreamError = new UpstreamError('exchange adapter unreachable', {
      code: EXCHANGE_ADAPTER_ERROR_CODES.UNREACHABLE,
    }),
  ): void {
    this.failure = error;
  }

  /** Records the call and returns the queued failure, if any. */
  private enter(operation: string, ctx: ExchangeCallContext): UpstreamError | null {
    this.calls.push({ operation, ctx });
    const e = this.failure;
    this.failure = null;
    return e;
  }

  private record(
    ctx: ExchangeCallContext,
    action: string,
    exchangeId: string,
    extra: Partial<HandshakeEvent> = {},
  ): void {
    this.events.unshift({
      exchangeId,
      action,
      actor: ctx.actor,
      result: 'ok',
      time: new Date().toISOString(),
      ...extra,
    });
  }

  /**
   * Saves the text of every mapping that carries `content` and returns the
   * mappings as the Adapter stores them (`content` replaced by a URL), or the
   * 400 MAPPING_INVALID error when a text does not check.
   */
  private saveMappings(peerId: string, items: MappingInput[]): Mapping[] | UpstreamError {
    const saved: Mapping[] = [];
    for (const { content, ...m } of items) {
      if (content === undefined) {
        saved.push(m);
        continue;
      }
      const check = checkContent(content);
      if (!check.valid) {
        return new UpstreamError('the mapping does not check', {
          code: EXCHANGE_ADAPTER_ERROR_CODES.REJECTED,
          details: { status: 400, adapterCode: 'MAPPING_INVALID', errors: check.errors },
        });
      }
      const url = `https://exchange-a.example.org/mappings/${peerId}/map-${this.nextMapping++}.${check.format}`;
      this.mappingTexts.set(`${peerId} ${m.schemaPack}`, {
        schemaPack: m.schemaPack,
        mapTo: m.mapTo,
        url,
        format: check.format ?? 'json',
        content,
      });
      saved.push({ ...m, mapping: url });
    }
    return saved;
  }

  private peer(id: string): Exchange | UpstreamError {
    return this.exchanges.get(id) ?? rejected(404, 'NOT_FOUND', `no exchange ${id}`);
  }

  private request(requestId: string): HandshakeRequest | UpstreamError {
    return this.requests.get(requestId) ?? rejected(404, 'NOT_FOUND', `no request ${requestId}`);
  }

  override async listExchanges(ctx: ExchangeCallContext): Promise<ExchangeResult<Exchange[]>> {
    const f = this.enter('listExchanges', ctx);
    if (f) return err(f);
    return ok([...this.exchanges.values()].sort((a, b) => a.id.localeCompare(b.id)));
  }

  override async getExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<Exchange>> {
    const f = this.enter('getExchange', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    return p instanceof UpstreamError ? err(p) : ok(p);
  }

  override async previewExchange(
    ctx: ExchangeCallContext,
    input: PreviewExchangeRequest,
  ): Promise<ExchangeResult<ExchangePreview>> {
    const f = this.enter('previewExchange', ctx);
    if (f) return err(f);
    const p = this.previews.get(input.domain);
    if (!p) {
      return err(
        new UpstreamError(`could not fetch ${input.domain}`, {
          code: EXCHANGE_ADAPTER_ERROR_CODES.PEER_FAILED,
          details: { status: 502, adapterCode: 'PEER_UNVERIFIED' },
        }),
      );
    }
    return ok({ ...p, connection: this.connectionOf(input.domain, p.connection) });
  }

  /** Packs of our pending outgoing requests to a peer, and the id of the newest. */
  private pendingTo(peerId: string): { packs: string[]; newest: string | undefined } {
    const pending = [...this.requests.values()]
      .filter((r) => r.peer === peerId && r.direction === 'outgoing' && r.state === 'pending')
      .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt));
    return {
      packs: [...new Set(pending.flatMap((r) => r.schemaPacks))].sort(byText),
      newest: pending[0]?.requestId,
    };
  }

  /**
   * Our relationship with a peer, from the peers and requests held here. A
   * peer with neither keeps the seeded value.
   */
  private connectionOf(peerId: string, seeded: Connection): Connection {
    const peer = this.exchanges.get(peerId);
    const { packs, newest } = this.pendingTo(peerId);
    if (!peer && packs.length === 0) return seeded;
    return {
      status:
        peer && (peer.status === 'active' || peer.status === 'suspended') ? peer.status : 'none',
      grantedPacks: peer ? [...peer.source].sort(byText) : [],
      ...(newest ? { pendingRequestId: newest } : {}),
      pendingPacks: packs,
    };
  }

  override async connectExchange(
    ctx: ExchangeCallContext,
    input: ConnectExchangeRequest,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('connectExchange', ctx);
    if (f) return err(f);
    if (input.schemaPacks.length === 0) {
      return err(rejected(400, 'INVALID_REQUEST', 'ask for at least one schema pack'));
    }
    const peer = this.exchanges.get(input.domain);
    const granted =
      peer && (peer.status === 'active' || peer.status === 'suspended')
        ? input.schemaPacks.filter((p) => peer.source.includes(p))
        : [];
    if (granted.length > 0) {
      return err(
        packsRefused(
          'PACKS_ALREADY_GRANTED',
          `${input.domain} already grants these packs`,
          granted,
        ),
      );
    }
    // Any pending outgoing request to the peer refuses a new one, whatever packs it asks for.
    const asked = this.pendingTo(input.domain).packs;
    if (asked.length > 0) {
      return err(
        packsRefused('REQUEST_PENDING', `a request to ${input.domain} is already pending`, asked),
      );
    }
    const mappings = this.saveMappings(input.domain, input.mappings);
    if (mappings instanceof UpstreamError) return err(mappings);
    const created: HandshakeRequest = {
      requestId: `req-${this.nextRequest++}`,
      peer: input.domain,
      direction: 'outgoing',
      state: 'pending',
      schemaPacks: [...input.schemaPacks].sort(byText),
      grantedPacks: [],
      mappings,
      issuedAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 7 * 24 * 3600 * 1000).toISOString(),
    };
    this.requests.set(created.requestId, created);
    this.record(ctx, 'connect', input.domain, {
      requestId: created.requestId,
      schemaPacks: created.schemaPacks,
    });
    return ok(created);
  }

  override async listRequests(
    ctx: ExchangeCallContext,
    filter: RequestFilter,
  ): Promise<ExchangeResult<HandshakeRequest[]>> {
    const f = this.enter('listRequests', ctx);
    if (f) return err(f);
    return ok(
      [...this.requests.values()]
        .filter((r) => (filter.direction ? r.direction === filter.direction : true))
        .filter((r) => (filter.state ? r.state === filter.state : true))
        .sort((a, b) => b.issuedAt.localeCompare(a.issuedAt)),
    );
  }

  /** Answers a pending incoming request: grants `granted`, or denies when it is empty. */
  private answer(
    ctx: ExchangeCallContext,
    action: 'approve' | 'reject',
    requestId: string,
    granted: string[] | null,
  ): ExchangeResult<HandshakeRequest> {
    const r = this.request(requestId);
    if (r instanceof UpstreamError) return err(r);
    if (r.state !== 'pending') {
      return err(rejected(409, 'NOT_PENDING', `request ${requestId} is ${r.state}`));
    }
    if (r.direction !== 'incoming') {
      return err(rejected(409, 'CONFLICT', `request ${requestId} is ours`));
    }
    if (granted) {
      const unasked = granted.find((p) => !r.schemaPacks.includes(p));
      if (unasked) return err(rejected(400, 'INVALID_REQUEST', `${unasked} was not asked for`));
    }
    let grantedPacks: string[] = [];
    if (granted) grantedPacks = granted.length > 0 ? [...granted].sort(byText) : r.schemaPacks;
    const updated: HandshakeRequest = {
      ...r,
      state: granted ? 'granted' : 'denied',
      grantedPacks,
    };
    this.requests.set(requestId, updated);
    this.record(ctx, action, r.peer, { requestId, schemaPacks: grantedPacks });
    return ok(updated);
  }

  override async approveRequest(
    ctx: ExchangeCallContext,
    requestId: string,
    input: ApproveRequestBody,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('approveRequest', ctx);
    if (f) return err(f);
    return this.answer(ctx, 'approve', requestId, input.schemaPacks);
  }

  override async rejectRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('rejectRequest', ctx);
    if (f) return err(f);
    return this.answer(ctx, 'reject', requestId, null);
  }

  override async resendRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('resendRequest', ctx);
    if (f) return err(f);
    const r = this.request(requestId);
    if (r instanceof UpstreamError) return err(r);
    if (r.state === 'expired') {
      return err(rejected(409, 'CONFLICT', `request ${requestId} has nothing to send`));
    }
    this.record(ctx, 'resend', r.peer, { requestId });
    return ok(r);
  }

  /** The request when it is our pending outgoing one; else the 409 NOT_PENDING error. */
  private ownPending(requestId: string): HandshakeRequest | UpstreamError {
    const r = this.request(requestId);
    if (r instanceof UpstreamError) return r;
    return r.direction === 'outgoing' && r.state === 'pending'
      ? r
      : rejected(409, 'NOT_PENDING', `request ${requestId} is not a pending request of ours`);
  }

  override async setRequestMappings(
    ctx: ExchangeCallContext,
    requestId: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('setRequestMappings', ctx);
    if (f) return err(f);
    const r = this.ownPending(requestId);
    if (r instanceof UpstreamError) return err(r);
    const mappings = this.saveMappings(r.peer, input.mappings);
    if (mappings instanceof UpstreamError) return err(mappings);
    const updated = { ...r, mappings };
    this.requests.set(requestId, updated);
    this.record(ctx, 'mappings', r.peer, { requestId });
    return ok(updated);
  }

  override async withdrawRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    const f = this.enter('withdrawRequest', ctx);
    if (f) return err(f);
    const r = this.ownPending(requestId);
    if (r instanceof UpstreamError) return err(r);
    const updated = { ...r, state: 'withdrawn', deliveredAt: new Date().toISOString() };
    this.requests.set(requestId, updated);
    this.record(ctx, 'withdraw', r.peer, { requestId });
    return ok(updated);
  }

  override async suspendExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SuspendExchangeResponse>> {
    const f = this.enter('suspendExchange', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    this.exchanges.set(id, { ...p, status: 'suspended' });
    this.record(ctx, 'suspend', id, { statusBefore: p.status, statusAfter: 'suspended' });
    return ok({ status: 'suspended', deleted: 0 });
  }

  override async syncExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SyncExchangeResponse>> {
    const f = this.enter('syncExchange', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    if (p.status !== 'active')
      return err(rejected(409, 'CONFLICT', `${id} is ${p.status}, not active`));
    if (p.source.length === 0)
      return err(rejected(409, 'CONFLICT', `we copy no records from ${id}`));
    this.record(ctx, 'sync', id, {});
    return ok({ status: 'started' });
  }

  override async resumeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<ResumeExchangeResponse>> {
    const f = this.enter('resumeExchange', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    this.exchanges.set(id, { ...p, status: 'active' });
    this.record(ctx, 'resume', id, { statusBefore: p.status, statusAfter: 'active' });
    return ok({ status: 'active' });
  }

  override async resumePack(
    ctx: ExchangeCallContext,
    id: string,
    schemaPack: string,
  ): Promise<ExchangeResult<Exchange>> {
    const f = this.enter('resumePack', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    const checks = p.schemaChecks ?? [];
    if (!checks.some((c) => c.schemaPack === schemaPack && c.state === 'paused'))
      return err(rejected(409, 'CONFLICT', `sync of ${schemaPack} is not paused`));
    const updated = {
      ...p,
      schemaChecks: checks.map((c) =>
        c.schemaPack === schemaPack ? { schemaPack, state: 'ok', checkedAt: c.checkedAt } : c,
      ),
    };
    this.exchanges.set(id, updated);
    this.record(ctx, 'sync_resumed', id, { schemaPacks: [schemaPack] });
    return ok(updated);
  }

  override async setMappings(
    ctx: ExchangeCallContext,
    id: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<Exchange>> {
    const f = this.enter('setMappings', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    const mappings = this.saveMappings(id, input.mappings);
    if (mappings instanceof UpstreamError) return err(mappings);
    const updated = { ...p, schemaMappings: mappings };
    this.exchanges.set(id, updated);
    this.record(ctx, 'mappings', id);
    return ok(updated);
  }

  override async removeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<RemoveExchangeResponse>> {
    const f = this.enter('removeExchange', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    this.exchanges.delete(id);
    this.record(ctx, 'remove', id, { statusBefore: p.status, statusAfter: 'absent' });
    return ok({ status: 'absent', deleted: 0 });
  }

  override async listEvents(
    ctx: ExchangeCallContext,
    filter: EventFilter,
  ): Promise<ExchangeResult<HandshakeEvent[]>> {
    const f = this.enter('listEvents', ctx);
    if (f) return err(f);
    return ok(
      this.events.filter((e) => (filter.exchangeId ? e.exchangeId === filter.exchangeId : true)),
    );
  }

  override async getSelf(ctx: ExchangeCallContext): Promise<ExchangeResult<SelfView>> {
    const f = this.enter('getSelf', ctx);
    if (f) return err(f);
    return this.self ? ok(this.self) : err(notConfigured());
  }

  override async publishSelf(
    ctx: ExchangeCallContext,
    input: PublishSelfRequest,
  ): Promise<ExchangeResult<SelfView>> {
    const f = this.enter('publishSelf', ctx);
    if (f) return err(f);
    if (!this.self) return err(notConfigured());
    const ttl = input.projectionTtl ?? 0;
    if (ttl < 0) return err(rejected(400, 'INVALID_REQUEST', 'projectionTtl must not be negative'));
    this.self = {
      ...this.self,
      registered: true,
      published: true,
      revision: (this.self.revision ?? 0) + 1,
      issuedAt: new Date().toISOString(),
      projectionTtl: ttl > 0 ? ttl : DEFAULT_PROJECTION_TTL,
      keyFingerprint: this.self.keyFingerprint ?? 'sha256:self',
      unpublished: [],
      changesKnown: true,
    };
    this.record(ctx, 'publish', this.self.id);
    return ok(this.self);
  }

  override async getMapping(
    ctx: ExchangeCallContext,
    id: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>> {
    const f = this.enter('getMapping', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    const m = this.mappingTexts.get(`${id} ${query.schemaPack}`);
    return m ? ok(m) : err(rejected(404, 'NOT_FOUND', `no mapping for ${query.schemaPack}`));
  }

  override async getRequestMapping(
    ctx: ExchangeCallContext,
    requestId: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>> {
    const f = this.enter('getRequestMapping', ctx);
    if (f) return err(f);
    const r = this.request(requestId);
    if (r instanceof UpstreamError) return err(r);
    const held = r.mappings.find((m) => m.schemaPack === query.schemaPack && m.mapping);
    const text = this.mappingTexts.get(`${r.peer} ${query.schemaPack}`);
    return held && text && text.url === held.mapping
      ? ok(text)
      : err(rejected(404, 'NOT_FOUND', `no mapping for ${query.schemaPack}`));
  }

  override async checkMapping(
    ctx: ExchangeCallContext,
    input: CheckMappingRequest,
  ): Promise<ExchangeResult<CheckMappingResponse>> {
    const f = this.enter('checkMapping', ctx);
    if (f) return err(f);
    return ok(checkContent(input.content));
  }

  override async testMapping(
    ctx: ExchangeCallContext,
    input: TestMappingRequest,
  ): Promise<ExchangeResult<TestMappingResponse>> {
    const f = this.enter('testMapping', ctx);
    if (f) return err(f);
    const p = this.peer(input.exchangeId);
    if (p instanceof UpstreamError) return err(p);
    const check = checkContent(input.content);
    if (!check.valid) {
      return err(
        new UpstreamError('the mapping does not check', {
          code: EXCHANGE_ADAPTER_ERROR_CODES.REJECTED,
          details: { status: 400, adapterCode: 'MAPPING_INVALID', errors: check.errors },
        }),
      );
    }
    const live = this.liveAccess.has(`${input.exchangeId} ${input.schemaPack}`);
    if (!live && input.sample === undefined) {
      return err(rejected(409, 'NO_SAMPLE', 'paste a sample record of the other exchange'));
    }
    const record = input.sample ?? { id: 'live-record-1' };
    return ok({ source: live ? 'live' : 'sample', input: record, output: record, errors: [] });
  }

  override async getSchema(
    ctx: ExchangeCallContext,
    query: SchemaQuery,
  ): Promise<ExchangeResult<SchemaView>> {
    const f = this.enter('getSchema', ctx);
    if (f) return err(f);
    const v = this.schemas.get(query.pack);
    return v ? ok(v) : err(rejected(404, 'NOT_FOUND', `${query.pack} is not one of our packs`));
  }
}
