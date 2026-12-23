/**
 * Exchange Adapter client contract, in the exchange-adapter-client package.
 *
 * The aggregator API calls the Exchange Adapter's Operator APIs
 * (`/exchange/v1/operator/*`) through this contract. The Zod schemas mirror the
 * Adapter's JSON views (`ExchangeView`, `PreviewView`, `RequestView`,
 * `EventView`, `Mapping`).
 *
 * Every method returns Result<T, UpstreamError> and never throws.
 */

import { z } from 'zod';
import type { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

// ─── Error codes ────────────────────────────────────────────────────────────

/** `UpstreamError.code` values the client returns. */
export const EXCHANGE_ADAPTER_ERROR_CODES = {
  /** No usable answer: timeout, connection failure, token grant failure, 5xx, or an unreadable body. */
  UNREACHABLE: 'EXCHANGE_ADAPTER_UNREACHABLE',
  /** The Adapter refused this service's token (401 or 403) after one token refresh. */
  AUTH_FAILED: 'EXCHANGE_ADAPTER_AUTH_FAILED',
  /** The Adapter refused the call (4xx other than 401 and 403). `details.status` is the HTTP status. */
  REJECTED: 'EXCHANGE_ADAPTER_REJECTED',
  /** The Adapter could not fetch or verify the other exchange (502 with an error body). */
  PEER_FAILED: 'EXCHANGE_ADAPTER_PEER_FAILED',
} as const;

/** One of the {@link EXCHANGE_ADAPTER_ERROR_CODES} values. */
export type ExchangeAdapterErrorCode =
  (typeof EXCHANGE_ADAPTER_ERROR_CODES)[keyof typeof EXCHANGE_ADAPTER_ERROR_CODES];

// ─── Wire schemas ───────────────────────────────────────────────────────────

/** Converts one of a peer's schema packs to one of this exchange's. */
export const MappingSchema = z.object({
  schemaPack: z.string().min(1),
  mapTo: z.string().min(1),
  mapping: z.string().optional(),
});
export type Mapping = z.infer<typeof MappingSchema>;

/** A peer exchange. `status` is `active`, `inactive` or `suspended`. */
export const ExchangeSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  /** Packs this exchange takes from the peer. */
  source: z.array(z.string()),
  /** Packs the peer takes from this exchange. */
  requester: z.array(z.string()),
  schemaMappings: z.array(MappingSchema),
  descriptorRevision: z.number().int().optional(),
  keyFingerprint: z.string().optional(),
});
export type Exchange = z.infer<typeof ExchangeSchema>;

/** Another exchange's verified documents, before connecting. */
export const ExchangePreviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  operator: z.string(),
  status: z.string(),
  revision: z.number().int(),
  keyFingerprint: z.string(),
  schemaPacks: z.array(z.string()),
  ageGatedDomains: z.array(z.string()),
  operatingProfile: z.array(z.string()).nullable(),
  ownSchemas: z.array(z.string()),
});
export type ExchangePreview = z.infer<typeof ExchangePreviewSchema>;

/** A handshake request. `direction` is `incoming` or `outgoing`; `state` is `pending`, `granted`, `denied` or `expired`. */
export const HandshakeRequestSchema = z.object({
  requestId: z.string(),
  peer: z.string(),
  direction: z.string(),
  state: z.string(),
  schemaPacks: z.array(z.string()),
  grantedPacks: z.array(z.string()),
  mappings: z.array(MappingSchema),
  issuedAt: z.string(),
  expiresAt: z.string(),
  deliveredAt: z.string().optional(),
  deliveryError: z.string().optional(),
});
export type HandshakeRequest = z.infer<typeof HandshakeRequestSchema>;

/** One recorded handshake action, with the person who took it. */
export const HandshakeEventSchema = z.object({
  exchangeId: z.string(),
  requestId: z.string().optional(),
  action: z.string(),
  actor: z.string(),
  statusBefore: z.string().optional(),
  statusAfter: z.string().optional(),
  schemaPacks: z.array(z.string()).optional(),
  result: z.string(),
  error: z.string().optional(),
  time: z.string(),
});
export type HandshakeEvent = z.infer<typeof HandshakeEventSchema>;

/** Result of suspending an exchange: the new status and how many copied records were purged. */
export const SuspendExchangeResponseSchema = z.object({
  status: z.string(),
  deleted: z.number().int(),
});
export type SuspendExchangeResponse = z.infer<typeof SuspendExchangeResponseSchema>;

/** Result of resuming an exchange. */
export const ResumeExchangeResponseSchema = z.object({ status: z.string() });
export type ResumeExchangeResponse = z.infer<typeof ResumeExchangeResponseSchema>;

/** Result of removing an exchange: `status` is `absent`. */
export const RemoveExchangeResponseSchema = z.object({
  status: z.string(),
  deleted: z.number().int(),
});
export type RemoveExchangeResponse = z.infer<typeof RemoveExchangeResponseSchema>;

// ─── Request bodies and queries ─────────────────────────────────────────────

/** Body of the preview call. */
export const PreviewExchangeRequestSchema = z.object({ domain: z.string().min(1) });
export type PreviewExchangeRequest = z.infer<typeof PreviewExchangeRequestSchema>;

/** Body of the connect call: the packs asked for and this exchange's mappings of them. */
export const ConnectExchangeRequestSchema = z.object({
  domain: z.string().min(1),
  schemaPacks: z.array(z.string().min(1)),
  mappings: z.array(MappingSchema),
});
export type ConnectExchangeRequest = z.infer<typeof ConnectExchangeRequestSchema>;

/** Body of the approve call. An empty list grants every pack asked for. */
export const ApproveRequestBodySchema = z.object({ schemaPacks: z.array(z.string().min(1)) });
export type ApproveRequestBody = z.infer<typeof ApproveRequestBodySchema>;

/** Body of the set-mappings call. */
export const SetMappingsRequestSchema = z.object({ mappings: z.array(MappingSchema) });
export type SetMappingsRequest = z.infer<typeof SetMappingsRequestSchema>;

/** Filter of the list-requests call. */
export const RequestFilterSchema = z.object({
  direction: z.enum(['incoming', 'outgoing']).optional(),
  state: z.string().min(1).optional(),
});
export type RequestFilter = z.infer<typeof RequestFilterSchema>;

/** Filter of the list-events call. */
export const EventFilterSchema = z.object({ exchangeId: z.string().min(1).optional() });
export type EventFilter = z.infer<typeof EventFilterSchema>;

/** Who is calling, and the trace id to forward. */
export interface ExchangeCallContext {
  /** The acting person's email. Sent as `x-exchange-actor`; the Adapter records it on every event. */
  actor: string;
  /** Inbound `x-request-id`, forwarded to the Adapter for tracing. */
  requestId?: string;
}

/** The outcome of every call: a value, or an {@link UpstreamError} with an {@link ExchangeAdapterErrorCode}. */
export type ExchangeResult<T> = Result<T, UpstreamError>;

// ─── Contract ───────────────────────────────────────────────────────────────

/**
 * Port for the Exchange Adapter's Operator APIs.
 *
 * Implementations:
 *   - Http: fetch-based client with a bearer token, timeout and retry.
 *   - InMemory: Map-backed implementation for unit tests.
 *   - Fake: in-memory with a `seed()` helper for consumer tests.
 */
export abstract class ExchangeAdapterClientBase {
  /**
   * Lists every peer exchange.
   *
   * @param ctx - The acting person and trace id.
   * @returns ok(peers); err(UpstreamError) otherwise.
   */
  abstract listExchanges(ctx: ExchangeCallContext): Promise<ExchangeResult<Exchange[]>>;

  /**
   * Reads one peer exchange.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   * @returns ok(peer); err with status 404 when there is no such peer.
   */
  abstract getExchange(ctx: ExchangeCallContext, id: string): Promise<ExchangeResult<Exchange>>;

  /**
   * Fetches and verifies another exchange's documents, without connecting.
   *
   * @param ctx - The acting person and trace id.
   * @param input - The other exchange's domain.
   * @returns ok(preview); err with code PEER_FAILED when the fetch or verification fails.
   */
  abstract previewExchange(
    ctx: ExchangeCallContext,
    input: PreviewExchangeRequest,
  ): Promise<ExchangeResult<ExchangePreview>>;

  /**
   * Sends a signed request for packs to another exchange.
   *
   * @param ctx - The acting person and trace id.
   * @param input - The domain, the packs asked for and this exchange's mappings.
   * @returns ok(outgoing pending request); err with status 409 when one to that peer is pending.
   */
  abstract connectExchange(
    ctx: ExchangeCallContext,
    input: ConnectExchangeRequest,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Lists handshake requests, newest first.
   *
   * @param ctx - The acting person and trace id.
   * @param filter - Optional direction and state.
   */
  abstract listRequests(
    ctx: ExchangeCallContext,
    filter: RequestFilter,
  ): Promise<ExchangeResult<HandshakeRequest[]>>;

  /**
   * Approves an incoming request, wholly or in part.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The incoming request.
   * @param input - The packs to grant; empty grants every pack asked for.
   */
  abstract approveRequest(
    ctx: ExchangeCallContext,
    requestId: string,
    input: ApproveRequestBody,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Rejects an incoming request.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The incoming request.
   */
  abstract rejectRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Sends a request, or the answer to one, again.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The request to send again.
   */
  abstract resendRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Stops all traffic with a peer and purges the records copied from it.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   */
  abstract suspendExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SuspendExchangeResponse>>;

  /**
   * Restores a suspended peer.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   */
  abstract resumeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<ResumeExchangeResponse>>;

  /**
   * Replaces this exchange's mappings of a peer's packs.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   * @param input - The new mappings.
   * @returns ok(peer with the new mappings).
   */
  abstract setMappings(
    ctx: ExchangeCallContext,
    id: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<Exchange>>;

  /**
   * Removes a peer and purges the records copied from it.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   */
  abstract removeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<RemoveExchangeResponse>>;

  /**
   * Lists handshake events, newest first.
   *
   * @param ctx - The acting person and trace id.
   * @param filter - Optional exchange id.
   */
  abstract listEvents(
    ctx: ExchangeCallContext,
    filter: EventFilter,
  ): Promise<ExchangeResult<HandshakeEvent[]>>;
}
