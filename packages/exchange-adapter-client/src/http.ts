/**
 * Fetch-based Exchange Adapter client, in the exchange-adapter-client package.
 *
 * Every call goes through {@link HttpExchangeAdapterClient.send}: bearer token
 * from the injected provider, `x-exchange-actor` header, a per-attempt timeout,
 * and exponential-backoff retries. A read is retried on timeouts, transport
 * errors, `429` and `5xx`. A change (POST, PUT, DELETE) is retried only on
 * `429`: after a timeout, a transport error or a `5xx` the Adapter may already
 * have applied it, so it is not sent again. A `401` gets one extra attempt with
 * a fresh token. Methods return `Result<T, UpstreamError>` and never throw.
 */

import { z } from 'zod';
import { UpstreamError, toError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import { stripTrailingSlashes } from '@aggregator-dpg/shared-primitives/url';
import type { SignalStackTokenProviderBase } from '@aggregator-dpg/signalstack-writer/interface';

import {
  EXCHANGE_ADAPTER_ERROR_CODES,
  ExchangeAdapterClientBase,
  CheckMappingResponseSchema,
  ExchangePreviewSchema,
  ExchangeSchema,
  HandshakeEventSchema,
  HandshakeRequestSchema,
  MappingContentSchema,
  MappingErrorSchema,
  RemoveExchangeResponseSchema,
  ResumeExchangeResponseSchema,
  SchemaViewSchema,
  SelfViewSchema,
  SuspendExchangeResponseSchema,
  SyncExchangeResponseSchema,
  TestMappingResponseSchema,
  type ApproveRequestBody,
  type CheckMappingRequest,
  type CheckMappingResponse,
  type ConnectExchangeRequest,
  type EventFilter,
  type Exchange,
  type ExchangeCallContext,
  type ExchangePreview,
  type ExchangeResult,
  type HandshakeEvent,
  type HandshakeRequest,
  type MappingContent,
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

/** Path prefix of the Adapter's Operator APIs. */
const OPERATOR_PATH = '/exchange/v1/operator';

/** Longest Adapter message kept in an error; the Adapter's messages are one sentence. */
const MAX_MESSAGE_CHARS = 500;

const TIMEOUT_ERROR_NAMES = new Set(['TimeoutError', 'AbortError']);

export interface HttpExchangeAdapterClientConfig {
  /** Base URL of the Adapter's internal port, e.g. `http://exchange-adapter:8081`. */
  baseUrl: string;
  /** Client-credentials token provider; the token is sent as `Authorization: Bearer`. */
  tokenProvider: SignalStackTokenProviderBase;
  /** Per-attempt request timeout in ms. */
  timeoutMs: number;
  /** Retries after the first attempt, for transport errors, timeouts, `429` and `5xx`. `0` disables retries. */
  maxRetries: number;
  /** Base backoff in ms between retries; doubles each attempt. `0` removes the delay. */
  retryBaseMs: number;
  /** Optional fetch override; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
}

/**
 * The error body of the Adapter: `{error, message}`. A refused mapping
 * (`MAPPING_INVALID`) also carries `errors`, and a refused connect
 * (`PACKS_ALREADY_GRANTED`, `REQUEST_PENDING`) carries `packs`, both kept in the
 * error's details; a malformed `errors` or `packs` is dropped.
 */
const AdapterErrorSchema = z.object({
  error: z.string(),
  message: z.string(),
  errors: z.array(MappingErrorSchema).optional().catch(undefined),
  packs: z.array(z.string()).optional().catch(undefined),
});

/** True when `s` is a status worth retrying: `429` or any `5xx`. */
function isRetryableStatus(s: number): boolean {
  return s === 429 || s >= 500;
}

/** Reads a string `name` from a thrown value, if it has one. */
function nameOf(v: unknown): string | undefined {
  return typeof v === 'object' && v !== null && 'name' in v && typeof v.name === 'string'
    ? v.name
    : undefined;
}

/** True when a thrown fetch error is a timeout or abort, on the value or its `cause`. */
function isTimeout(e: unknown): boolean {
  const outer = nameOf(e);
  const inner = typeof e === 'object' && e !== null && 'cause' in e ? nameOf(e.cause) : undefined;
  return (
    (outer !== undefined && TIMEOUT_ERROR_NAMES.has(outer)) ||
    (inner !== undefined && TIMEOUT_ERROR_NAMES.has(inner))
  );
}

/** Fetch init with headers as a plain record, so the 401 retry can replace one header. */
type SendInit = Omit<RequestInit, 'headers'> & { headers: Record<string, string> };

/** One call to send: the Adapter path, method, optional JSON body and query. */
interface Call<T> {
  operation: string;
  method: 'GET' | 'POST' | 'PUT' | 'DELETE';
  path: string;
  query?: Record<string, string | undefined>;
  body?: unknown;
  schema: z.ZodType<T>;
}

export class HttpExchangeAdapterClient extends ExchangeAdapterClientBase {
  private readonly baseUrl: string;
  private readonly tokenProvider: SignalStackTokenProviderBase;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly retryBaseMs: number;
  private readonly fetchImpl: typeof fetch;

  /**
   * @throws {Error} When `baseUrl` is empty or the timeout is not positive. Construction runs at boot, with no caller to return a Result to.
   */
  constructor(config: HttpExchangeAdapterClientConfig) {
    super();
    if (!config.baseUrl) throw new Error('HttpExchangeAdapterClient requires baseUrl');
    if (Number.isNaN(config.timeoutMs) || config.timeoutMs <= 0) {
      throw new Error('HttpExchangeAdapterClient requires a positive timeoutMs');
    }
    this.baseUrl = stripTrailingSlashes(config.baseUrl);
    this.tokenProvider = config.tokenProvider;
    this.timeoutMs = config.timeoutMs;
    this.maxRetries = Math.max(0, config.maxRetries);
    this.retryBaseMs = Math.max(0, config.retryBaseMs);
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  override listExchanges(ctx: ExchangeCallContext): Promise<ExchangeResult<Exchange[]>> {
    return this.send(ctx, {
      operation: 'listExchanges',
      method: 'GET',
      path: '/exchanges',
      schema: z.array(ExchangeSchema),
    });
  }

  override getExchange(ctx: ExchangeCallContext, id: string): Promise<ExchangeResult<Exchange>> {
    return this.send(ctx, {
      operation: 'getExchange',
      method: 'GET',
      path: `/exchanges/${encodeURIComponent(id)}`,
      schema: ExchangeSchema,
    });
  }

  override previewExchange(
    ctx: ExchangeCallContext,
    input: PreviewExchangeRequest,
  ): Promise<ExchangeResult<ExchangePreview>> {
    return this.send(ctx, {
      operation: 'previewExchange',
      method: 'POST',
      path: '/exchanges/preview',
      body: input,
      schema: ExchangePreviewSchema,
    });
  }

  override connectExchange(
    ctx: ExchangeCallContext,
    input: ConnectExchangeRequest,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'connectExchange',
      method: 'POST',
      path: '/exchanges',
      body: input,
      schema: HandshakeRequestSchema,
    });
  }

  override listRequests(
    ctx: ExchangeCallContext,
    filter: RequestFilter,
  ): Promise<ExchangeResult<HandshakeRequest[]>> {
    return this.send(ctx, {
      operation: 'listRequests',
      method: 'GET',
      path: '/requests',
      query: { direction: filter.direction, state: filter.state },
      schema: z.array(HandshakeRequestSchema),
    });
  }

  override approveRequest(
    ctx: ExchangeCallContext,
    requestId: string,
    input: ApproveRequestBody,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'approveRequest',
      method: 'POST',
      path: `/requests/${encodeURIComponent(requestId)}/approve`,
      body: input,
      schema: HandshakeRequestSchema,
    });
  }

  override rejectRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'rejectRequest',
      method: 'POST',
      path: `/requests/${encodeURIComponent(requestId)}/reject`,
      schema: HandshakeRequestSchema,
    });
  }

  override resendRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'resendRequest',
      method: 'POST',
      path: `/requests/${encodeURIComponent(requestId)}/resend`,
      schema: HandshakeRequestSchema,
    });
  }

  override setRequestMappings(
    ctx: ExchangeCallContext,
    requestId: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'setRequestMappings',
      method: 'PUT',
      path: `/requests/${encodeURIComponent(requestId)}/mappings`,
      body: input,
      schema: HandshakeRequestSchema,
    });
  }

  override withdrawRequest(
    ctx: ExchangeCallContext,
    requestId: string,
  ): Promise<ExchangeResult<HandshakeRequest>> {
    return this.send(ctx, {
      operation: 'withdrawRequest',
      method: 'POST',
      path: `/requests/${encodeURIComponent(requestId)}/withdraw`,
      schema: HandshakeRequestSchema,
    });
  }

  override suspendExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SuspendExchangeResponse>> {
    return this.send(ctx, {
      operation: 'suspendExchange',
      method: 'POST',
      path: `/exchanges/${encodeURIComponent(id)}/suspend`,
      schema: SuspendExchangeResponseSchema,
    });
  }

  override syncExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<SyncExchangeResponse>> {
    return this.send(ctx, {
      operation: 'syncExchange',
      method: 'POST',
      path: `/exchanges/${encodeURIComponent(id)}/sync`,
      schema: SyncExchangeResponseSchema,
    });
  }

  override resumePack(
    ctx: ExchangeCallContext,
    id: string,
    schemaPack: string,
  ): Promise<ExchangeResult<Exchange>> {
    return this.send(ctx, {
      operation: 'resumePack',
      method: 'POST',
      path: `/exchanges/${encodeURIComponent(id)}/packs/resume`,
      body: { schemaPack },
      schema: ExchangeSchema,
    });
  }

  override resumeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<ResumeExchangeResponse>> {
    return this.send(ctx, {
      operation: 'resumeExchange',
      method: 'POST',
      path: `/exchanges/${encodeURIComponent(id)}/resume`,
      schema: ResumeExchangeResponseSchema,
    });
  }

  override setMappings(
    ctx: ExchangeCallContext,
    id: string,
    input: SetMappingsRequest,
  ): Promise<ExchangeResult<Exchange>> {
    return this.send(ctx, {
      operation: 'setMappings',
      method: 'PUT',
      path: `/exchanges/${encodeURIComponent(id)}/mappings`,
      body: input,
      schema: ExchangeSchema,
    });
  }

  override removeExchange(
    ctx: ExchangeCallContext,
    id: string,
  ): Promise<ExchangeResult<RemoveExchangeResponse>> {
    return this.send(ctx, {
      operation: 'removeExchange',
      method: 'DELETE',
      path: `/exchanges/${encodeURIComponent(id)}`,
      schema: RemoveExchangeResponseSchema,
    });
  }

  override listEvents(
    ctx: ExchangeCallContext,
    filter: EventFilter,
  ): Promise<ExchangeResult<HandshakeEvent[]>> {
    return this.send(ctx, {
      operation: 'listEvents',
      method: 'GET',
      path: '/events',
      query: { exchangeId: filter.exchangeId },
      schema: z.array(HandshakeEventSchema),
    });
  }

  override getSelf(ctx: ExchangeCallContext): Promise<ExchangeResult<SelfView>> {
    return this.send(ctx, {
      operation: 'getSelf',
      method: 'GET',
      path: '/self',
      schema: SelfViewSchema,
    });
  }

  override publishSelf(
    ctx: ExchangeCallContext,
    input: PublishSelfRequest,
  ): Promise<ExchangeResult<SelfView>> {
    return this.send(ctx, {
      operation: 'publishSelf',
      method: 'POST',
      path: '/self/publish',
      body: input,
      schema: SelfViewSchema,
    });
  }

  override getMapping(
    ctx: ExchangeCallContext,
    id: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>> {
    return this.send(ctx, {
      operation: 'getMapping',
      method: 'GET',
      path: `/exchanges/${encodeURIComponent(id)}/mapping`,
      query: { schemaPack: query.schemaPack },
      schema: MappingContentSchema,
    });
  }

  override getRequestMapping(
    ctx: ExchangeCallContext,
    requestId: string,
    query: MappingQuery,
  ): Promise<ExchangeResult<MappingContent>> {
    return this.send(ctx, {
      operation: 'getRequestMapping',
      method: 'GET',
      path: `/requests/${encodeURIComponent(requestId)}/mapping`,
      query: { schemaPack: query.schemaPack },
      schema: MappingContentSchema,
    });
  }

  override checkMapping(
    ctx: ExchangeCallContext,
    input: CheckMappingRequest,
  ): Promise<ExchangeResult<CheckMappingResponse>> {
    return this.send(ctx, {
      operation: 'checkMapping',
      method: 'POST',
      path: '/mappings/check',
      body: input,
      schema: CheckMappingResponseSchema,
    });
  }

  override testMapping(
    ctx: ExchangeCallContext,
    input: TestMappingRequest,
  ): Promise<ExchangeResult<TestMappingResponse>> {
    return this.send(ctx, {
      operation: 'testMapping',
      method: 'POST',
      path: '/mappings/test',
      body: input,
      schema: TestMappingResponseSchema,
    });
  }

  override getSchema(
    ctx: ExchangeCallContext,
    query: SchemaQuery,
  ): Promise<ExchangeResult<SchemaView>> {
    return this.send(ctx, {
      operation: 'getSchema',
      method: 'GET',
      path: '/schemas',
      query: { pack: query.pack },
      schema: SchemaViewSchema,
    });
  }

  /**
   * Sends one call and turns the answer into a Result.
   *
   * @param ctx - The acting person and trace id.
   * @param call - What to send and the schema of a successful body.
   * @returns ok(parsed body) on 2xx; otherwise err(UpstreamError) with an exchange-adapter code.
   */
  private async send<T>(ctx: ExchangeCallContext, call: Call<T>): Promise<ExchangeResult<T>> {
    const token = await this.tokenProvider.getToken();
    if (!token.success) {
      return err(
        new UpstreamError('exchange adapter token grant failed', {
          code: EXCHANGE_ADAPTER_ERROR_CODES.UNREACHABLE,
          cause: token.error,
          details: { operation: call.operation, tokenError: token.error.code },
        }),
      );
    }

    const headers: Record<string, string> = {
      accept: 'application/json',
      authorization: `Bearer ${token.value}`,
      'x-exchange-actor': ctx.actor,
    };
    if (ctx.requestId) headers['x-request-id'] = ctx.requestId;
    if (call.body !== undefined) headers['content-type'] = 'application/json';
    const init: SendInit = {
      method: call.method,
      headers,
      ...(call.body !== undefined ? { body: JSON.stringify(call.body) } : {}),
    };

    let res: Response;
    try {
      res = await this.requestWithRetry(this.urlFor(call), init);
    } catch (e) {
      const cause = toError(e);
      const timedOut = isTimeout(e);
      return err(
        new UpstreamError(
          timedOut
            ? `exchange adapter ${call.operation} timed out after ${this.timeoutMs}ms`
            : `exchange adapter ${call.operation} transport failure: ${cause.message}`,
          {
            cause,
            code: EXCHANGE_ADAPTER_ERROR_CODES.UNREACHABLE,
            details: { operation: call.operation, timedOut },
          },
        ),
      );
    }

    return res.ok ? this.parseSuccess(call, res) : this.parseFailure(call, res);
  }

  /** Builds the absolute URL, leaving out query parameters that are unset. */
  private urlFor<T>(call: Call<T>): string {
    const url = new URL(`${this.baseUrl}${OPERATOR_PATH}${call.path}`);
    for (const [key, value] of Object.entries(call.query ?? {})) {
      if (value !== undefined && value !== '') url.searchParams.set(key, value);
    }
    return url.toString();
  }

  /**
   * Fetches with a per-attempt timeout and exponential-backoff retry. A change
   * is retried only on `429` (see the module comment).
   *
   * A `401` gets one extra attempt with a new token; that attempt does not use
   * the retry budget and has no backoff. If the refresh fails, the `401` is returned.
   *
   * @param url - Absolute request URL.
   * @param init - Fetch init; the `signal` is supplied per attempt.
   * @returns The final `Response` (success, non-retryable, or retries exhausted).
   * @throws The last transport or timeout error when every attempt threw.
   */
  private async requestWithRetry(url: string, init: SendInit): Promise<Response> {
    let currentInit = init;
    let refreshed = false;
    let attempt = 0;
    const isChange = init.method !== 'GET';
    for (;;) {
      try {
        const res = await this.fetchImpl(url, {
          ...currentInit,
          signal: AbortSignal.timeout(this.timeoutMs),
        });

        if (res.status === 401 && !refreshed) {
          refreshed = true;
          this.tokenProvider.invalidate();
          const next = await this.tokenProvider.getToken();
          if (next.success) {
            currentInit = {
              ...currentInit,
              headers: { ...currentInit.headers, authorization: `Bearer ${next.value}` },
            };
            continue;
          }
          return res;
        }

        const retryable = isChange ? res.status === 429 : isRetryableStatus(res.status);
        if (attempt < this.maxRetries && retryable) {
          await this.backoff(attempt);
          attempt += 1;
          continue;
        }
        return res;
      } catch (e) {
        if (attempt < this.maxRetries && !isChange) {
          await this.backoff(attempt);
          attempt += 1;
          continue;
        }
        throw e;
      }
    }
  }

  /** Sleeps for `retryBaseMs * 2^attempt` ms before the next retry. */
  private backoff(attempt: number): Promise<void> {
    const ms = this.retryBaseMs * 2 ** attempt;
    if (ms <= 0) return Promise.resolve();
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  /** Validates a 2xx body against the call's schema. */
  private async parseSuccess<T>(call: Call<T>, res: Response): Promise<ExchangeResult<T>> {
    let json: unknown;
    try {
      json = await res.json();
    } catch (e) {
      return err(this.badResponse(call, 'body is not JSON', toError(e)));
    }
    const parsed = call.schema.safeParse(json);
    if (!parsed.success) {
      return err(
        this.badResponse(call, 'body does not match the expected shape', undefined, {
          issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`),
        }),
      );
    }
    return ok(parsed.data);
  }

  private badResponse<T>(
    call: Call<T>,
    reason: string,
    cause?: Error,
    details: Record<string, unknown> = {},
  ): UpstreamError {
    return new UpstreamError(
      `exchange adapter ${call.operation} returned a bad response: ${reason}`,
      {
        code: EXCHANGE_ADAPTER_ERROR_CODES.UNREACHABLE,
        ...(cause ? { cause } : {}),
        details: { operation: call.operation, ...details },
      },
    );
  }

  /**
   * Maps a non-2xx answer to an error code.
   *
   * 401 and 403 mean this service's token was refused, not that the person did
   * something wrong, so they are not passed through as a user-facing status.
   */
  private async parseFailure<T>(call: Call<T>, res: Response): Promise<ExchangeResult<T>> {
    const status = res.status;
    const body = AdapterErrorSchema.safeParse(await res.json().catch(() => null));
    const adapterCode = body.success ? body.data.error : undefined;
    const message = (body.success ? body.data.message : `HTTP ${status}`).slice(
      0,
      MAX_MESSAGE_CHARS,
    );
    const details = {
      operation: call.operation,
      status,
      adapterCode,
      ...(body.success && body.data.errors ? { errors: body.data.errors } : {}),
      ...(body.success && body.data.packs ? { packs: body.data.packs } : {}),
    };

    if (status === 401 || status === 403) {
      return err(
        new UpstreamError(`exchange adapter refused this service's token: ${message}`, {
          code: EXCHANGE_ADAPTER_ERROR_CODES.AUTH_FAILED,
          details,
        }),
      );
    }
    if (status === 502 && body.success) {
      return err(
        new UpstreamError(message, { code: EXCHANGE_ADAPTER_ERROR_CODES.PEER_FAILED, details }),
      );
    }
    if (status >= 400 && status < 500 && status !== 429) {
      return err(
        new UpstreamError(message, { code: EXCHANGE_ADAPTER_ERROR_CODES.REJECTED, details }),
      );
    }
    return err(
      new UpstreamError(`exchange adapter ${call.operation} failed: ${message}`, {
        code: EXCHANGE_ADAPTER_ERROR_CODES.UNREACHABLE,
        details,
      }),
    );
  }
}
