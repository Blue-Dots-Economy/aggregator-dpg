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
  type ConnectExchangeRequest,
  type EventFilter,
  type Exchange,
  type ExchangeCallContext,
  type ExchangePreview,
  type ExchangeResult,
  type HandshakeEvent,
  type HandshakeRequest,
  type PreviewExchangeRequest,
  type RemoveExchangeResponse,
  type RequestFilter,
  type ResumeExchangeResponse,
  type SetMappingsRequest,
  type SuspendExchangeResponse,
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

export class InMemoryExchangeAdapterClient extends ExchangeAdapterClientBase {
  protected readonly exchanges = new Map<string, Exchange>();
  protected readonly requests = new Map<string, HandshakeRequest>();
  protected readonly previews = new Map<string, ExchangePreview>();
  protected events: HandshakeEvent[] = [];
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
    return ok(p);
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
    const pending = [...this.requests.values()].some(
      (r) => r.peer === input.domain && r.direction === 'outgoing' && r.state === 'pending',
    );
    if (pending) {
      return err(rejected(409, 'CONFLICT', `a request to ${input.domain} is already pending`));
    }
    const created: HandshakeRequest = {
      requestId: `req-${this.nextRequest++}`,
      peer: input.domain,
      direction: 'outgoing',
      state: 'pending',
      schemaPacks: [...input.schemaPacks].sort(),
      grantedPacks: [],
      mappings: input.mappings,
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
    if (r.direction !== 'incoming' || r.state !== 'pending') {
      return err(rejected(409, 'CONFLICT', `request ${requestId} is ${r.state}`));
    }
    if (granted) {
      const unasked = granted.find((p) => !r.schemaPacks.includes(p));
      if (unasked) return err(rejected(400, 'INVALID_REQUEST', `${unasked} was not asked for`));
    }
    const grantedPacks = granted ? (granted.length > 0 ? [...granted].sort() : r.schemaPacks) : [];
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

  override async setMappings(
    ctx: ExchangeCallContext,
    id: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<Exchange>> {
    const f = this.enter('setMappings', ctx);
    if (f) return err(f);
    const p = this.peer(id);
    if (p instanceof UpstreamError) return err(p);
    const updated = { ...p, schemaMappings: input.mappings };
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
}
