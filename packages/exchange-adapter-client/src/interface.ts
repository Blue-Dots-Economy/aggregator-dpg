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
  /**
   * The Adapter refused the call (4xx other than 401 and 403). `details.status` is the HTTP status,
   * `details.adapterCode` its error code (e.g. `PACKS_ALREADY_GRANTED`, `REQUEST_PENDING`, `NOT_PENDING`, `SYNC_RUNNING`)
   * and `details.packs` the packs a 409 names.
   */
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

/**
 * One mapping in a connect or set-mappings body. `content` is the mapping text
 * (JSON or YAML) in place of `mapping`: the Adapter checks it, saves it, and
 * answers with the resulting `mapping` URL.
 */
export const MappingInputSchema = MappingSchema.extend({
  content: z.string().min(1).optional(),
});
export type MappingInput = z.infer<typeof MappingInputSchema>;

/** What changed in one version of a schema, by field path (`parent.child`, `list[].child`). */
export const SchemaDiffSchema = z.object({
  added: z.array(z.string()),
  removed: z.array(z.string()),
  retyped: z.array(z.object({ field: z.string(), from: z.string(), to: z.string() })),
  requiredAdded: z.array(z.string()),
});
export type SchemaDiff = z.infer<typeof SchemaDiffSchema>;

/**
 * The schema check of one pack we copy from a peer. `state` is `ok` or
 * `paused`; a paused pack is not synced and its copies stay until they expire.
 * `reason` is `schema_changed` (a breaking change, with `diff` and `breaking`)
 * or `failures` (more than 5 % of a run's records failed: `failed` of `seen`).
 * `newerPacks` are newer versions of the pack the peer publishes.
 */
export const SchemaCheckSchema = z.object({
  schemaPack: z.string(),
  state: z.string(),
  reason: z.string().optional(),
  diff: z
    .object({ theirs: SchemaDiffSchema.optional(), ours: SchemaDiffSchema.optional() })
    .optional(),
  breaking: z.array(z.string()).optional(),
  seen: z.number().int().optional(),
  failed: z.number().int().optional(),
  checkedAt: z.string(),
  newerPacks: z.array(z.string()).optional(),
});
export type SchemaCheck = z.infer<typeof SchemaCheckSchema>;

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
  /** Each copied pack's schema check. */
  schemaChecks: z.array(SchemaCheckSchema).optional(),
});
export type Exchange = z.infer<typeof ExchangeSchema>;

/**
 * How this exchange stands with another one: `status` is `active`, `suspended`
 * or `none`. `grantedPacks` are the packs it grants us (active or suspended);
 * `pendingPacks` are the packs of our pending outgoing request(s), whose id
 * (the newest) is `pendingRequestId`.
 */
export const ConnectionSchema = z.object({
  status: z.string(),
  grantedPacks: z.array(z.string()),
  pendingRequestId: z.string().optional(),
  pendingPacks: z.array(z.string()),
});
export type Connection = z.infer<typeof ConnectionSchema>;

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
  /** Our current relationship with this exchange. */
  connection: ConnectionSchema,
});
export type ExchangePreview = z.infer<typeof ExchangePreviewSchema>;

/** A handshake request. `direction` is `incoming` or `outgoing`; `state` is `pending`, `granted`, `denied`, `expired` or `withdrawn`. */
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
  /** JSON text: why a pack's sync paused or its schema changed. */
  detail: z.string().optional(),
  time: z.string(),
});
export type HandshakeEvent = z.infer<typeof HandshakeEventSchema>;

/** Result of suspending an exchange: the new status and how many copied records were purged. */
export const SuspendExchangeResponseSchema = z.object({
  status: z.string(),
  deleted: z.number().int(),
});
export type SuspendExchangeResponse = z.infer<typeof SuspendExchangeResponseSchema>;

/** Result of starting a sync of a peer: `status` is `started`. */
export const SyncExchangeResponseSchema = z.object({ status: z.string() });
export type SyncExchangeResponse = z.infer<typeof SyncExchangeResponseSchema>;

/** Result of resuming an exchange. */
export const ResumeExchangeResponseSchema = z.object({ status: z.string() });
export type ResumeExchangeResponse = z.infer<typeof ResumeExchangeResponseSchema>;

/** Result of removing an exchange: `status` is `absent`. */
export const RemoveExchangeResponseSchema = z.object({
  status: z.string(),
  deleted: z.number().int(),
});
export type RemoveExchangeResponse = z.infer<typeof RemoveExchangeResponseSchema>;

/** This exchange's own publishing state. `registered` and `published` are false until the first publish. */
export const SelfViewSchema = z.object({
  id: z.string(),
  name: z.string(),
  registered: z.boolean(),
  published: z.boolean(),
  revision: z.number().int().optional(),
  issuedAt: z.string().optional(),
  /** Seconds another exchange may keep its copies of our records. */
  projectionTtl: z.number().int().optional(),
  keyFingerprint: z.string().optional(),
  schemaPacks: z.array(z.string()),
  /**
   * What Publish would change: each item schema served now that is not
   * published (`added`), published but no longer served (`removed`), or
   * changed since (`changed`). Absent or null when unknown (`changesKnown` false).
   */
  unpublished: z
    .array(z.object({ itemType: z.string(), pack: z.string(), change: z.string() }))
    .nullish(),
  changesKnown: z.boolean().optional(),
});
export type SelfView = z.infer<typeof SelfViewSchema>;

/** The saved mapping of one pack, as text. `format` is `json` or `yaml`; `url` is where it is served. */
export const MappingContentSchema = z.object({
  schemaPack: z.string(),
  mapTo: z.string(),
  url: z.string(),
  format: z.string(),
  content: z.string(),
});
export type MappingContent = z.infer<typeof MappingContentSchema>;

/** A problem found in a mapping; `line` (1-based) is present when the Adapter knows it. */
export const MappingErrorSchema = z.object({
  message: z.string(),
  line: z.number().int().optional(),
});
export type MappingError = z.infer<typeof MappingErrorSchema>;

/** Result of checking a mapping. `format` is what the text was read as. */
export const CheckMappingResponseSchema = z.object({
  valid: z.boolean(),
  format: z.string().optional(),
  errors: z.array(MappingErrorSchema),
});
export type CheckMappingResponse = z.infer<typeof CheckMappingResponseSchema>;

/** A problem our schema finds in the converted record; `field` is present when it names one. */
export const MappingTestErrorSchema = z.object({
  field: z.string().optional(),
  message: z.string(),
});
export type MappingTestError = z.infer<typeof MappingTestErrorSchema>;

/** Result of running a mapping on one record: where the record came from, it, its conversion, and our schema's errors. */
export const TestMappingResponseSchema = z.object({
  source: z.enum(['live', 'sample']),
  input: z.unknown(),
  output: z.unknown(),
  errors: z.array(MappingTestErrorSchema),
});
export type TestMappingResponse = z.infer<typeof TestMappingResponseSchema>;

/** One field of a schema pack. `private` fields are held back from other exchanges. */
export const SchemaFieldSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  type: z.string().optional(),
  required: z.boolean(),
  private: z.boolean(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean()])).optional(),
  format: z.string().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
});
export type SchemaField = z.infer<typeof SchemaFieldSchema>;

/** One of this exchange's schema packs, readable: its fields, grouped into sections when the schema has them. */
export const SchemaViewSchema = z.object({
  pack: z.string(),
  title: z.string(),
  sections: z.array(z.object({ title: z.string(), fields: z.array(z.string()) })).optional(),
  fields: z.array(SchemaFieldSchema),
});
export type SchemaView = z.infer<typeof SchemaViewSchema>;

// ─── Request bodies and queries ─────────────────────────────────────────────

/** Body of the preview call. */
export const PreviewExchangeRequestSchema = z.object({ domain: z.string().min(1) });
export type PreviewExchangeRequest = z.infer<typeof PreviewExchangeRequestSchema>;

/** Body of the connect call: the packs asked for and this exchange's mappings of them. */
export const ConnectExchangeRequestSchema = z.object({
  domain: z.string().min(1),
  schemaPacks: z.array(z.string().min(1)),
  mappings: z.array(MappingInputSchema),
});
export type ConnectExchangeRequest = z.infer<typeof ConnectExchangeRequestSchema>;

/** Body of the approve call. An empty list grants every pack asked for. */
export const ApproveRequestBodySchema = z.object({ schemaPacks: z.array(z.string().min(1)) });
export type ApproveRequestBody = z.infer<typeof ApproveRequestBodySchema>;

/** Body of the set-mappings call. */
export const SetMappingsRequestSchema = z.object({ mappings: z.array(MappingInputSchema) });
export type SetMappingsRequest = z.infer<typeof SetMappingsRequestSchema>;

/** Body of the publish-self call. `projectionTtl` is positive seconds; 0 or absent means the Adapter's default (7200). */
export const PublishSelfRequestSchema = z.object({
  projectionTtl: z.number().int().nonnegative().optional(),
});
export type PublishSelfRequest = z.infer<typeof PublishSelfRequestSchema>;

/** Query of the get-mapping call: the peer's pack whose mapping to read. */
export const MappingQuerySchema = z.object({ schemaPack: z.string().min(1) });
export type MappingQuery = z.infer<typeof MappingQuerySchema>;

/** Body of the check-mapping call. */
export const CheckMappingRequestSchema = z.object({ content: z.string().min(1) });
export type CheckMappingRequest = z.infer<typeof CheckMappingRequestSchema>;

/**
 * Body of the test-mapping call. `sample` is one record of the peer's pack,
 * needed only when this exchange has no live access to the peer for that pack.
 */
export const TestMappingRequestSchema = z.object({
  exchangeId: z.string().min(1),
  schemaPack: z.string().min(1),
  mapTo: z.string().min(1),
  content: z.string().min(1),
  sample: z.record(z.string(), z.unknown()).optional(),
});
export type TestMappingRequest = z.infer<typeof TestMappingRequestSchema>;

/** Query of the get-schema call: one of this exchange's own packs. */
export const SchemaQuerySchema = z.object({ pack: z.string().min(1) });
export type SchemaQuery = z.infer<typeof SchemaQuerySchema>;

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
   * @returns ok(outgoing pending request); err with status 409 and adapter code PACKS_ALREADY_GRANTED
   *   or REQUEST_PENDING (`details.packs` names the packs) when a pack asked for is already granted or pending.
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
   * Sends a request, the answer to one, or a withdrawal again.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The request to send again.
   */
  abstract resendRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Replaces the mappings of our own pending outgoing request.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The outgoing pending request.
   * @param input - The new mappings.
   * @returns ok(request with the new mappings); err with status 409 and adapter code NOT_PENDING
   *   unless it is our pending outgoing request, 400 MAPPING_INVALID for a mapping that does not check.
   */
  abstract setRequestMappings(
    ctx: ExchangeCallContext,
    requestId: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<HandshakeRequest>>;

  /**
   * Withdraws our pending outgoing request and tells the other exchange.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The outgoing pending request.
   * @returns ok(request, state `withdrawn`, with `deliveredAt` or `deliveryError`); err with status 409
   *   and adapter code NOT_PENDING unless it is our pending outgoing request.
   */
  abstract withdrawRequest(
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
   * Starts a sync of the records we copy from an active peer now, without
   * waiting for its interval. Returns once the sync has started; a sync already
   * running is a 409 `SYNC_RUNNING`.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   */
  abstract syncExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SyncExchangeResponse>>;

  /**
   * Resumes the sync of one pack paused by its schema check: the schemas it
   * paused on are accepted, and the next sync tests them on its records.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   * @param schemaPack - The paused pack.
   * @returns ok(the exchange); err with status 409 when the pack is not paused.
   */
  abstract resumePack(
    ctx: ExchangeCallContext,
    id: string,
    schemaPack: string,
  ): Promise<ExchangeResult<Exchange>>;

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

  /**
   * Reads this exchange's own publishing state.
   *
   * @param ctx - The acting person and trace id.
   * @returns ok(self view); err with status 404 when publishing is not configured on the Adapter.
   */
  abstract getSelf(ctx: ExchangeCallContext): Promise<ExchangeResult<SelfView>>;

  /**
   * Registers this exchange the first time, then signs and writes its documents at the next revision.
   *
   * @param ctx - The acting person and trace id.
   * @param input - The projection TTL in seconds.
   * @returns ok(self view after publishing); err with status 400 for a bad body, 404 when publishing is not configured.
   */
  abstract publishSelf(
    ctx: ExchangeCallContext,
    input: PublishSelfRequest,
  ): Promise<ExchangeResult<SelfView>>;

  /**
   * Reads the saved mapping of one of a peer's packs, as text.
   *
   * @param ctx - The acting person and trace id.
   * @param id - The peer's exchange id.
   * @param query - The peer's pack.
   * @returns ok(mapping); err with status 404 when the pack has no mapping, code PEER_FAILED when its URL cannot be fetched.
   */
  abstract getMapping(
    ctx: ExchangeCallContext,
    id: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>>;

  /**
   * Reads the saved mapping of one pack on a request, as text.
   *
   * @param ctx - The acting person and trace id.
   * @param requestId - The request's id.
   * @param query - The pack whose mapping to read.
   * @returns ok(mapping); err with status 404 for an unknown request or a pack with no mapping,
   *   code PEER_FAILED when its URL cannot be fetched.
   */
  abstract getRequestMapping(
    ctx: ExchangeCallContext,
    requestId: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>>;

  /**
   * Parses a mapping and compiles its expressions, without saving it.
   *
   * @param ctx - The acting person and trace id.
   * @param input - The mapping text (JSON or YAML).
   * @returns ok({valid, format, errors}); a mapping with errors is still ok, with `valid` false.
   */
  abstract checkMapping(
    ctx: ExchangeCallContext,
    input: CheckMappingRequest,
  ): Promise<ExchangeResult<CheckMappingResponse>>;

  /**
   * Runs a mapping on one record and reports the result and our schema's errors.
   *
   * @param ctx - The acting person and trace id.
   * @param input - The peer, its pack, our schema, the mapping text, and a sample record when there is no live access.
   * @returns ok(result); err with status 409 and adapter code NO_SAMPLE when there is no live access and no sample.
   */
  abstract testMapping(
    ctx: ExchangeCallContext,
    input: TestMappingRequest,
  ): Promise<ExchangeResult<TestMappingResponse>>;

  /**
   * Reads one of this exchange's own schema packs as a field list.
   *
   * @param ctx - The acting person and trace id.
   * @param query - The pack.
   * @returns ok(schema view); err with status 404 when the pack is not one of this exchange's.
   */
  abstract getSchema(
    ctx: ExchangeCallContext,
    query: SchemaQuery,
  ): Promise<ExchangeResult<SchemaView>>;
}
