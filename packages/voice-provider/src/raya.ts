/**
 * Raya HTTP adapter for the campaign voice channel.
 *
 * `dispatch()` calls `POST /batch` to create the batch and validate each
 * contact. If at least one contact is accepted, it calls
 * `POST /batch/{batchId}/start` to start dialling. Other packages get an
 * instance only through {@link getVoiceProvider}.
 *
 * Calls use a timeout, retries with exponential backoff, and typed errors. On
 * a `429`, the wait comes from the body's `retry_after` (seconds), then the
 * `Retry-After` header.
 *
 * `providerResponse` is stored on `campaign_job.provider_response`. It is
 * built from a whitelist, never the raw payload, because Raya's
 * `errors[].value` and `data[]` contain PII.
 *
 * On a retry (`input.reuseExisting`), `dispatch()` reuses an existing batch
 * with the same name instead of creating a duplicate. It never reports more
 * contacts as `accepted` than Raya confirms.
 *
 * @module @aggregator-dpg/voice-provider
 */

import { z } from 'zod';
import {
  AuthError,
  UpstreamError,
  ValidationError,
  toError,
} from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { stripTrailingSlashes } from '@aggregator-dpg/shared-primitives/url';

import {
  VoiceProviderBase,
  brandCuratedProviderResponse,
  type CuratedProviderResponse,
  type VoiceDispatchInput,
  type VoiceDispatchResult,
} from './interface.js';

/**
 * One entry of `errors[]` in Raya's `POST /batch` response. `value` contains
 * PII and is never persisted.
 */
const RayaRowErrorSchema = z.object({
  row: z.unknown().optional(),
  field: z.unknown().optional(),
  value: z.unknown().optional(),
  message: z.unknown().optional(),
});

/**
 * Raya's `POST /batch` response (only the fields this adapter reads). Field
 * values are checked where they are used. `errors` that is not an array reads
 * as empty. `data[]` contains PII and is never persisted.
 */
const RayaCreateBatchResponseSchema = z.object({
  status: z.unknown().optional(),
  message: z.unknown().optional(),
  batchId: z.unknown().optional(),
  totalRows: z.unknown().optional(),
  validRows: z.unknown().optional(),
  invalidRows: z.unknown().optional(),
  contactsInserted: z.unknown().optional(),
  errors: z.array(z.unknown()).catch([]),
  data: z.unknown().optional(),
});
type RayaCreateBatchResponse = z.infer<typeof RayaCreateBatchResponseSchema>;

/** Raya's `POST /batch/{id}/start` response (only the fields this adapter reads). */
const RayaStartBatchResponseSchema = z.object({
  id: z.unknown().optional(),
  status: z.unknown().optional(),
  total_contacts: z.unknown().optional(),
  completed_contacts: z.unknown().optional(),
  unanswered_contacts: z.unknown().optional(),
  schedule: z.unknown().optional(),
  max_retries: z.unknown().optional(),
  concurrency: z.unknown().optional(),
  retry_after_hrs: z.unknown().optional(),
});
type RayaStartBatchResponse = z.infer<typeof RayaStartBatchResponseSchema>;

/** One entry of `batches[]` in Raya's `GET /batch` response. */
const RayaBatchSummarySchema = z.object({
  id: z.unknown().optional(),
  name: z.unknown().optional(),
  agent_id: z.unknown().optional(),
  total_contacts: z.unknown().optional(),
});

/**
 * Raya's `GET /batch` response (only the fields this adapter reads). Used by
 * {@link RayaVoiceProvider.findExistingBatch}. `batches` that is not an array
 * reads as empty.
 */
const RayaListBatchesResponseSchema = z.object({
  batches: z.array(z.unknown()).catch([]),
});

/** The parts of a Raya error body kept in error details. `/start` uses `error`. */
const RayaErrorBodySchema = z.object({
  message: z.string().min(1).optional(),
  error: z.string().min(1).optional(),
  errors: z.array(z.unknown()).optional(),
});

const PHONE_DIGITS_REGEX = /\d{7,}/g;

const PHONE_MASK = '***';

/** Masks phone-like digit runs in a Raya message. */
function maskPhoneNumbers(text: string): string {
  return text.replace(PHONE_DIGITS_REGEX, PHONE_MASK);
}

/** One contact row Raya refused (1-based `row`), without the PII `value`. */
const RayaRowIssueSchema = z.object({
  row: z.number(),
  field: z.string().optional(),
  message: z.string(),
});

type RayaRowIssue = z.infer<typeof RayaRowIssueSchema>;

/** The `retry_after` field of a Raya `429` body, in seconds. */
const RayaRateLimitBodySchema = z.object({ retry_after: z.unknown().optional() });

/**
 * Whitelist of `POST /batch` response fields safe to persist. Excludes
 * `errors` and `data`, which contain PII.
 */
const CREATE_RESPONSE_PERSIST_KEYS = [
  'status',
  'message',
  'totalRows',
  'validRows',
  'invalidRows',
  'batchId',
  'contactsInserted',
] as const satisfies readonly (keyof RayaCreateBatchResponse)[];

/** Whitelist of `POST /batch/{id}/start` response fields safe to persist. */
const START_RESPONSE_PERSIST_KEYS = [
  'id',
  'status',
  'total_contacts',
  'completed_contacts',
  'unanswered_contacts',
  'schedule',
  'max_retries',
  'concurrency',
  'retry_after_hrs',
] as const satisfies readonly (keyof RayaStartBatchResponse)[];

/**
 * Reduces the raw `POST /batch` response to the persistence whitelist.
 *
 * @param payload - The raw parsed create-response body.
 * @returns Only the whitelisted fields present on `payload`, branded {@link CuratedProviderResponse}.
 */
function curateCreateResponse(payload: RayaCreateBatchResponse): CuratedProviderResponse {
  const out: Record<string, unknown> = {};
  for (const key of CREATE_RESPONSE_PERSIST_KEYS) {
    if (payload[key] !== undefined) out[key] = payload[key];
  }
  return brandCuratedProviderResponse(out);
}

/**
 * Reduces the raw `POST /batch/{id}/start` response to the persistence
 * whitelist.
 *
 * @param payload - The raw parsed start-response body.
 * @returns The whitelisted fields, or `{}` if `payload` is not an object.
 */
function curateStartResponse(payload: unknown): CuratedProviderResponse {
  const out: Record<string, unknown> = {};
  const parsed = RayaStartBatchResponseSchema.safeParse(payload);
  if (parsed.success) {
    for (const key of START_RESPONSE_PERSIST_KEYS) {
      if (parsed.data[key] !== undefined) out[key] = parsed.data[key];
    }
  }
  return brandCuratedProviderResponse(out);
}

/** Configuration for {@link RayaVoiceProvider}. */
export interface RayaVoiceProviderOptions {
  /** Base URL of the Raya API, e.g. `https://raya.example.com/api`. No trailing slash required. */
  baseUrl: string;
  /** Raya API key, sent as `X-API-Key` on every request. */
  apiKey: string;
  /** Optional per-attempt request timeout in ms; off by default. */
  timeoutMs?: number;
  /**
   * Max total attempts per HTTP call (create or start) before giving up.
   * Default `3`. Retries transport errors, timeouts, `429` and `5xx`; other
   * `4xx` are not retried.
   */
  maxAttempts?: number;
  /** Rate-limit gate awaited before every call (see `acquireRayaSlot`). */
  acquireSlot: () => Promise<void>;
  /** Optional override; defaults to global `fetch`. */
  fetchImpl?: typeof fetch;
  /** Sleep used for retry backoff. Defaults to `setTimeout`. Injectable for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export class RayaVoiceProvider extends VoiceProviderBase {
  private readonly baseUrl: string;
  private readonly apiKey: string;
  private readonly timeoutMs: number | undefined;
  private readonly maxAttempts: number;
  private readonly acquireSlot: () => Promise<void>;
  private readonly fetchImpl: typeof fetch;
  private readonly sleep: (ms: number) => Promise<void>;

  constructor(opts: RayaVoiceProviderOptions) {
    super();
    if (!opts.baseUrl) throw new Error('RayaVoiceProvider requires baseUrl');
    if (!opts.apiKey) throw new Error('RayaVoiceProvider requires apiKey');
    if (!opts.acquireSlot) throw new Error('RayaVoiceProvider requires acquireSlot');
    this.baseUrl = stripTrailingSlashes(opts.baseUrl);
    this.apiKey = opts.apiKey;
    this.timeoutMs = opts.timeoutMs;
    this.maxAttempts = opts.maxAttempts ?? 3;
    this.acquireSlot = opts.acquireSlot;
    this.fetchImpl = opts.fetchImpl ?? fetch;
    this.sleep = opts.sleep ?? defaultSleep;
  }

  /**
   * Creates a Raya batch from `input.contacts`, then starts it.
   *
   * If no contact is accepted, start is skipped and `providerResponse.start`
   * is `null`.
   *
   * When `input.reuseExisting` is true, it first looks for a batch with the
   * same `input.batchName`. A match is reused and create is skipped, so a
   * retry after a failed start does not create a duplicate batch. The lookup
   * is skipped on a first attempt, where no such batch can exist.
   *
   * @param input - The batch definition and the `reuseExisting` retry hint.
   * @returns The batch reference and per-contact outcome, or Err if create failed.
   */
  override async dispatch(
    input: VoiceDispatchInput,
  ): Promise<Result<VoiceDispatchResult, BaseError>> {
    const existing = input.reuseExisting
      ? await this.findExistingBatch(input.agentRef, input.batchName)
      : undefined;

    let providerBatchRef: string;
    let accepted: string[];
    let rejected: { ref: string; error: string }[];
    let createResponse: CuratedProviderResponse;

    if (existing) {
      providerBatchRef = String(existing.batchId);
      const demoted: { ref: string; error: string }[] = [];
      // Only `total_contacts` is known for a reused batch. Reject any
      // contacts beyond that count.
      accepted = demoteExcess(
        input.contacts.map((c) => c.ref),
        existing.totalContacts,
        'raya_batch_reused_short_count',
        demoted,
      );
      rejected = demoted;
      createResponse = brandCuratedProviderResponse({
        status: 'reused',
        message: 'existing batch reused after a transient start-call retry',
        batchId: existing.batchId,
        contactsInserted: existing.totalContacts,
      });
    } else {
      await this.acquireSlot();
      const createResult = await this.request(RayaCreateBatchResponseSchema, 'POST', '/batch', {
        agent_id: input.agentRef,
        batch_name: input.batchName,
        // Variables first: a profile field named like a Raya contact key (a
        // provider's own `contact_phone`) must not overwrite the cleaned value.
        contacts: input.contacts.map((c) => ({
          ...c.variables,
          contact_name: c.name,
          contact_phone: c.phone,
          ...(c.countryCode ? { country_code: c.countryCode } : {}),
          ref: c.ref,
        })),
      });
      if (!createResult.success) return err(attachRejectedContacts(createResult.error, input));
      const createPayload = createResult.value;

      if (typeof createPayload.batchId !== 'number') {
        return err(
          new UpstreamError('raya batch create returned unexpected payload', {
            code: 'RAYA_BAD_RESPONSE',
            details: { payload: curateCreateResponse(createPayload) },
          }),
        );
      }
      providerBatchRef = String(createPayload.batchId);
      ({ accepted, rejected } = this.splitAcceptedRejected(input, createPayload));
      createResponse = curateCreateResponse(createPayload);
    }

    if (accepted.length === 0) {
      return ok({
        providerBatchRef,
        accepted,
        rejected,
        providerResponse: { create: createResponse, start: null },
      });
    }

    // Send the caller's startOptions as given, without defaults.
    await this.acquireSlot();
    const startBody: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(input.startOptions)) {
      if (value !== undefined) startBody[key] = value;
    }
    const startResult = await this.request(
      z.unknown(),
      'POST',
      `/batch/${providerBatchRef}/start`,
      startBody,
    );
    if (!startResult.success) return err(startResult.error);

    return ok({
      providerBatchRef,
      accepted,
      rejected,
      providerResponse: {
        create: createResponse,
        start: curateStartResponse(startResult.value),
      },
    });
  }

  /**
   * Finds an existing batch with this name for this agent.
   *
   * Lists the newest 100 batches for the agent and matches the name exactly.
   * A failed lookup is treated as "not found".
   *
   * @param agentRef - The agent this batch belongs to.
   * @param batchName - The batch name to match; it always carries the job id.
   * @returns The batch id and contact count, or `undefined` if not found.
   */
  private async findExistingBatch(
    agentRef: string,
    batchName: string,
  ): Promise<{ batchId: number; totalContacts: number } | undefined> {
    await this.acquireSlot();
    const result = await this.request(
      RayaListBatchesResponseSchema,
      'GET',
      `/batch?agent_id=${encodeURIComponent(agentRef)}&limit=100&sort=desc`,
      undefined,
    );
    if (!result.success) return undefined;
    const batches = result.value.batches.flatMap((entry) => {
      const parsed = RayaBatchSummarySchema.safeParse(entry);
      return parsed.success ? [parsed.data] : [];
    });
    // The server already filters by `agent_id`; check it again here.
    const match = batches.find((b) => b.name === batchName && b.agent_id === agentRef);
    if (!match || typeof match.id !== 'number') return undefined;
    const totalContacts = typeof match.total_contacts === 'number' ? match.total_contacts : 0;
    return { batchId: match.id, totalContacts };
  }

  /**
   * Splits contacts into accepted and rejected from Raya's create response.
   *
   * Maps each 1-based `errors[].row` to its contact. Never reports more
   * accepted contacts than Raya confirms:
   *
   *   1. A duplicate row is counted once.
   *   2. For each error with no usable `row` (or that is not an object), one
   *      contact from the end of the accepted list is rejected with
   *      `raya_unmapped_rejection`.
   *   3. Contacts beyond `contactsInserted` (or `validRows`) are rejected with
   *      `raya_short_count`.
   *
   * @param input - The dispatch input whose `contacts` order the rows index into.
   * @param payload - Raya's create-response payload (`errors`, `contactsInserted`, `validRows`).
   * @returns The accepted vs. rejected contact refs.
   */
  private splitAcceptedRejected(
    input: VoiceDispatchInput,
    payload: RayaCreateBatchResponse,
  ): { accepted: string[]; rejected: { ref: string; error: string }[] } {
    const rejectedRefs = new Set<string>();
    const rejected: { ref: string; error: string }[] = [];
    let unmappedCount = 0;
    for (const entry of payload.errors) {
      const parsed = RayaRowErrorSchema.safeParse(entry);
      if (!parsed.success) {
        unmappedCount += 1;
        continue;
      }
      const e = parsed.data;
      const row = typeof e.row === 'number' ? e.row : undefined;
      if (row === undefined || row < 1 || row > input.contacts.length) {
        unmappedCount += 1;
        continue;
      }
      const contact = input.contacts[row - 1];
      if (!contact || rejectedRefs.has(contact.ref)) continue;
      rejectedRefs.add(contact.ref);
      rejected.push({ ref: contact.ref, error: resolveRejectionReason(e) });
    }

    let accepted = input.contacts.map((c) => c.ref).filter((ref) => !rejectedRefs.has(ref));

    if (unmappedCount > 0) {
      accepted = demoteExcess(
        accepted,
        accepted.length - unmappedCount,
        'raya_unmapped_rejection',
        rejected,
      );
    }

    const declaredAccepted = firstFiniteNumber(payload.contactsInserted, payload.validRows);
    if (declaredAccepted !== undefined) {
      accepted = demoteExcess(accepted, declaredAccepted, 'raya_short_count', rejected);
    }

    return { accepted, rejected };
  }

  /**
   * Performs one Raya API call with a per-attempt timeout and retries.
   *
   * Retries transport errors, timeouts, `429` and `5xx`, up to
   * {@link maxAttempts} tries. A `429` waits for Raya's signalled delay when
   * given (see {@link resolveRetryAfterMs}). A `401` returns `AuthError` and
   * other `4xx` return `ValidationError`, without retry. Exhausted retries
   * return `UpstreamError`.
   *
   * @param schema - Schema for the 2xx body. A body that does not match is `RAYA_BAD_RESPONSE`.
   * @param method - HTTP method.
   * @param path - Path appended to `baseUrl` (leading slash).
   * @param body - JSON request body.
   * @returns ok(parsed body) on 2xx; err(BaseError) otherwise.
   */
  private async request<T>(
    schema: z.ZodType<T, z.ZodTypeDef, unknown>,
    method: string,
    path: string,
    body: unknown,
  ): Promise<Result<T, BaseError>> {
    const url = `${this.baseUrl}${path}`;
    let attemptsMade = 0;

    for (;;) {
      attemptsMade += 1;
      const attempt = await this.attemptFetch(method, url, body);

      if (!attempt.ok) {
        if (attemptsMade < this.maxAttempts) {
          await this.backoff(attemptsMade);
          continue;
        }
        return err(transportFailureError(path, this.timeoutMs, attempt));
      }

      const outcome = await classifyResponse(attempt.res, path, schema);
      if (outcome.kind === 'result') return outcome.result;

      // 429 or 5xx — transient, retry within budget.
      if (attemptsMade < this.maxAttempts) {
        await this.backoff(attemptsMade, outcome.retryAfterMs);
        continue;
      }
      return err(await exhaustedRetryError(path, attempt.res));
    }
  }

  /**
   * Makes one HTTP attempt with the per-attempt timeout.
   *
   * @param method - HTTP method.
   * @param url - Full request URL.
   * @param body - JSON request body.
   * @returns The `Response`, or the transport failure and whether it timed out.
   */
  private async attemptFetch(method: string, url: string, body: unknown): Promise<FetchAttempt> {
    const controller = this.timeoutMs ? new AbortController() : undefined;
    const timer = controller ? setTimeout(() => controller.abort(), this.timeoutMs) : undefined;
    try {
      const res = await this.fetchImpl(url, {
        method,
        headers: { 'content-type': 'application/json', 'X-API-Key': this.apiKey },
        body: JSON.stringify(body),
        ...(controller ? { signal: controller.signal } : {}),
      });
      return { ok: true, res };
    } catch (e) {
      const cause = toError(e);
      return { ok: false, aborted: cause.name === 'AbortError', cause };
    } finally {
      if (timer) clearTimeout(timer);
    }
  }

  /**
   * Sleeps before the next retry. Uses `overrideMs` when given, otherwise
   * `200ms * 2^(attempt-1)`.
   */
  private backoff(attempt: number, overrideMs?: number): Promise<void> {
    const ms = overrideMs ?? 200 * 2 ** (attempt - 1);
    if (ms <= 0) return Promise.resolve();
    return this.sleep(ms);
  }
}

/** Result of one raw `fetch` attempt inside {@link RayaVoiceProvider.request}'s retry loop. */
type FetchAttempt = { ok: true; res: Response } | { ok: false; aborted: boolean; cause: Error };

/** Result of {@link classifyResponse}: a final result, or retry. */
type ResponseOutcome<T> =
  { kind: 'result'; result: Result<T, BaseError> } | { kind: 'retry'; retryAfterMs?: number };

/**
 * Classifies one Raya response.
 *
 * A 2xx body that matches `schema` parses to `ok`. A `401` maps to
 * `AuthError`, and other `4xx` to `ValidationError`. A `429` or `5xx` returns
 * `{ kind: 'retry' }`, with the `429` wait if given.
 *
 * @param res - The response to classify.
 * @param path - The request path, for error messages.
 * @param schema - Schema for the 2xx body.
 * @returns Either the terminal `Result` to return, or a retry signal.
 */
async function classifyResponse<T>(
  res: Response,
  path: string,
  schema: z.ZodType<T, z.ZodTypeDef, unknown>,
): Promise<ResponseOutcome<T>> {
  if (res.ok) {
    let body: unknown;
    try {
      body = await res.json();
    } catch (e) {
      return {
        kind: 'result',
        result: err(
          new UpstreamError('raya returned a malformed JSON body', {
            cause: e,
            code: 'RAYA_BAD_RESPONSE',
          }),
        ),
      };
    }
    const parsed = schema.safeParse(body);
    if (!parsed.success) {
      return {
        kind: 'result',
        result: err(
          new UpstreamError(`raya ${path} returned an unexpected body`, {
            code: 'RAYA_BAD_RESPONSE',
            details: { issues: parsed.error.issues.map((i) => i.path.join('.') || '(root)') },
          }),
        ),
      };
    }
    return { kind: 'result', result: ok(parsed.data) };
  }

  if (res.status === 401) {
    return {
      kind: 'result',
      result: err(
        new AuthError(`raya ${path} returned 401`, {
          code: 'RAYA_UNAUTHORIZED',
          details: await errorDetails(res),
        }),
      ),
    };
  }

  if (res.status !== 429 && res.status < 500) {
    return {
      kind: 'result',
      result: err(
        new ValidationError(`raya ${path} returned ${res.status}`, {
          code: 'RAYA_BAD_REQUEST',
          details: await errorDetails(res),
        }),
      ),
    };
  }

  // 429 or 5xx: the caller decides whether to retry.
  const retryAfterMs = res.status === 429 ? await resolveRetryAfterMs(res) : undefined;
  return retryAfterMs !== undefined ? { kind: 'retry', retryAfterMs } : { kind: 'retry' };
}

/**
 * Builds the `UpstreamError` for a failed fetch after the last retry.
 *
 * @param path - The request path, for the error message.
 * @param timeoutMs - The configured per-attempt timeout, for the message text.
 * @param attempt - The failed attempt's classification.
 */
function transportFailureError(
  path: string,
  timeoutMs: number | undefined,
  attempt: { aborted: boolean; cause: Error },
): UpstreamError {
  return new UpstreamError(
    attempt.aborted
      ? `raya ${path} timed out after ${timeoutMs}ms`
      : `raya ${path} transport failure: ${attempt.cause.message}`,
    { cause: attempt.cause, code: attempt.aborted ? 'RAYA_TIMEOUT' : 'RAYA_TRANSPORT_FAILED' },
  );
}

/**
 * Builds the `UpstreamError` for a `429` or `5xx` after the last retry.
 *
 * @param path - The request path, for the error message.
 * @param res - The final failed response.
 */
async function exhaustedRetryError(path: string, res: Response): Promise<UpstreamError> {
  return new UpstreamError(`raya ${path} returned ${res.status}`, {
    code: 'RAYA_UPSTREAM_ERROR',
    details: await errorDetails(res),
  });
}

/**
 * Builds the details of a Raya error: the status and, when the body is JSON
 * with a top-level string `message`, that message.
 *
 * The raw body is never kept, because Raya echoes contact PII in
 * `errors[].value` and `data[]`.
 *
 * Consumes the response body.
 *
 * @param res - The failed response.
 * @returns `{ status }`, plus `message` when the body has one.
 */
async function errorDetails(
  res: Response,
): Promise<{ status: number; message?: string; rowErrors?: RayaRowIssue[] }> {
  const bodyText = await safeReadText(res);
  let body: unknown;
  try {
    body = JSON.parse(bodyText);
  } catch {
    return { status: res.status };
  }
  const parsed = RayaErrorBodySchema.safeParse(body);
  if (!parsed.success) return { status: res.status };
  const message = parsed.data.message ?? parsed.data.error;
  const rowErrors = (parsed.data.errors ?? [])
    .map(parseRowIssue)
    .filter((issue): issue is RayaRowIssue => issue !== undefined);
  return {
    status: res.status,
    ...(message ? { message: maskPhoneNumbers(message) } : {}),
    ...(rowErrors.length > 0 ? { rowErrors } : {}),
  };
}

/** Reads one `errors[]` entry as a {@link RayaRowIssue}, dropping `value`. */
function parseRowIssue(entry: unknown): RayaRowIssue | undefined {
  const parsed = RayaRowErrorSchema.safeParse(entry);
  if (!parsed.success || typeof parsed.data.row !== 'number') return undefined;
  const { row, field, message } = parsed.data;
  return {
    row,
    ...(typeof field === 'string' ? { field } : {}),
    message: typeof message === 'string' ? maskPhoneNumbers(message) : 'rejected',
  };
}

/** Adds `details.rejected: [{ ref, error }]` by mapping Raya's row errors to contacts. */
function attachRejectedContacts(error: BaseError, input: VoiceDispatchInput): BaseError {
  const rowErrors = z.array(RayaRowIssueSchema).safeParse(error.details?.['rowErrors']);
  if (!(error instanceof ValidationError) || !rowErrors.success) return error;
  const byRef = new Map<string, string[]>();
  for (const issue of rowErrors.data) {
    const contact = input.contacts[issue.row - 1];
    if (!contact) continue;
    byRef.set(contact.ref, [...(byRef.get(contact.ref) ?? []), resolveRejectionReason(issue)]);
  }
  if (byRef.size === 0) return error;
  const rejected = [...byRef].map(([ref, reasons]) => ({ ref, error: reasons.join('; ') }));
  return new ValidationError(error.message, {
    code: error.code,
    cause: error.cause,
    details: { ...error.details, rejected },
  });
}

/**
 * Returns the rejection reason for one `errors[]` entry: `field: message`,
 * then `message`, then `field`, then `'rejected'`.
 *
 * @param e - One entry from Raya's create-response `errors` array.
 * @returns The reason string to store for the rejected contact.
 */
function resolveRejectionReason(e: { field?: unknown; message?: unknown }): string {
  const field = typeof e.field === 'string' ? e.field : undefined;
  if (typeof e.message !== 'string') return field ?? 'rejected';
  const message = maskPhoneNumbers(e.message);
  return field ? `${field}: ${message}` : message;
}

/**
 * Moves refs beyond `allowedCount` from `acceptedRefs` into `rejected`.
 *
 * Mutates `rejected` in place.
 *
 * @param acceptedRefs - The currently-accepted contact refs, in dispatch order.
 * @param allowedCount - The maximum count that may legitimately stay accepted.
 * @param reason - The rejection reason recorded for any demoted ref.
 * @param rejected - Rejected-list accumulator; demoted refs are pushed here.
 * @returns The (possibly shortened) accepted list.
 */
function demoteExcess(
  acceptedRefs: string[],
  allowedCount: number,
  reason: string,
  rejected: { ref: string; error: string }[],
): string[] {
  const safeAllowed = Math.max(0, allowedCount);
  if (acceptedRefs.length <= safeAllowed) return acceptedRefs;
  for (const ref of acceptedRefs.slice(safeAllowed)) {
    rejected.push({ ref, error: reason });
  }
  return acceptedRefs.slice(0, safeAllowed);
}

/**
 * Returns the first finite number among `values`, or `undefined`.
 *
 * @param values - Candidate values, tried in order.
 */
function firstFiniteNumber(...values: unknown[]): number | undefined {
  for (const v of values) {
    if (typeof v === 'number' && Number.isFinite(v)) return v;
  }
  return undefined;
}

/**
 * Default `setTimeout`-based sleep, used when no `sleep` is injected.
 *
 * @param ms - Milliseconds to wait.
 */
function defaultSleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Resolves how long to wait before retrying a `429`, in ms.
 *
 * Reads the body's `retry_after` (seconds), then the `Retry-After` header.
 * Raya sends the body field.
 *
 * Consumes the response body. Do not read it again.
 *
 * @param res - The `429` response.
 * @returns The wait in ms, or `undefined` to use the computed backoff.
 */
async function resolveRetryAfterMs(res: Response): Promise<number | undefined> {
  try {
    const bodyText = await res.text();
    if (bodyText) {
      const parsed = RayaRateLimitBodySchema.safeParse(JSON.parse(bodyText));
      const bodySeconds = parsed.success ? parsed.data.retry_after : undefined;
      if (typeof bodySeconds === 'number' && Number.isFinite(bodySeconds) && bodySeconds >= 0) {
        return bodySeconds * 1000;
      }
    }
  } catch {
    // Non-JSON or unreadable body: try the header.
  }
  const header = res.headers.get('retry-after');
  if (!header) return undefined;
  const seconds = Number(header);
  if (!Number.isFinite(seconds) || seconds < 0) return undefined;
  return seconds * 1000;
}

async function safeReadText(res: Response): Promise<string> {
  try {
    return await res.text();
  } catch {
    return '';
  }
}
