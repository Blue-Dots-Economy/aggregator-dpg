/** HTTP client for notification-service `POST /v1/notify`, in the notification-client package. */

import { z } from 'zod';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import type { SignalStackTokenProviderBase } from '@aggregator-dpg/signalstack-writer/interface';
import {
  NotificationClientBase,
  NotifyTokenRefusedError,
  NotifyTransportError,
  type NotifyEvent,
  type NotifyResult,
  type NotifySendError,
  type NotifySendOptions,
} from './interface.js';

export interface NotificationClientConfig {
  /** NS base URL. A path on it, such as a proxy prefix, is kept before `/v1/notify`. */
  baseUrl: string;
  /** Usually a `KeycloakClientCredentialsTokenProvider` for the `aggregator-notify` client. */
  tokens: SignalStackTokenProviderBase;
  fetchImpl?: typeof fetch;
  /** Per-request timeout. Defaults to {@link DEFAULT_NOTIFY_TIMEOUT_MS}. */
  timeoutMs?: number;
}

export const DEFAULT_NOTIFY_TIMEOUT_MS = 5_000;

/**
 * NS's own codes are snake_case, kebab-case or UPPER_SNAKE. Anything else is a
 * human title such as `Payload Too Large`, which is not stored as a code.
 */
const NS_CODE_PATTERN = /^(?:[a-z][a-z0-9]*(?:[_-][a-z0-9]+)*|[A-Z][A-Z0-9]*(?:_[A-Z0-9]+)*)$/;

const AcceptedResponseSchema = z.object({
  notification_event_id: z.string().min(1),
  correlation_id: z.string(),
});

/** NS errors are `application/problem+json`; only `error` and `kind` are read. */
const ErrorResponseSchema = z
  .object({
    error: z.string().min(1).optional().catch(undefined),
    kind: z.enum(['caller', 'configuration']).optional().catch(undefined),
  })
  .catch({});

export class NotificationClient extends NotificationClientBase {
  private readonly url: string;
  private readonly tokens: SignalStackTokenProviderBase;
  private readonly fetchImpl: typeof fetch;
  private readonly timeoutMs: number;

  constructor(config: NotificationClientConfig) {
    super();
    const url = new URL(config.baseUrl);
    const prefix = url.pathname.endsWith('/') ? url.pathname.slice(0, -1) : url.pathname;
    url.pathname = `${prefix}/v1/notify`;
    this.url = url.toString();
    this.tokens = config.tokens;
    this.fetchImpl = config.fetchImpl ?? fetch;
    this.timeoutMs = config.timeoutMs ?? DEFAULT_NOTIFY_TIMEOUT_MS;
  }

  override async send(
    event: NotifyEvent,
    options: NotifySendOptions = {},
  ): Promise<Result<NotifyResult, NotifySendError>> {
    try {
      return ok(await this.verdict(event, options.signal));
    } catch (e) {
      if (e instanceof NotifyTransportError || e instanceof NotifyTokenRefusedError) return err(e);
      throw e;
    }
  }

  private async verdict(event: NotifyEvent, signal?: AbortSignal): Promise<NotifyResult> {
    const body = JSON.stringify({ ...event, priority: event.priority ?? 'normal' });

    let res = await this.post(body, event.correlation_id, signal);
    if (res.status === 401) {
      // A cached token can be rejected before its stated expiry (secret
      // rotated, Keycloak restarted). Refresh once; a second 401 is a refusal.
      await res.body?.cancel().catch(() => undefined);
      this.tokens.invalidate();
      res = await this.post(body, event.correlation_id, signal);
    }

    const json = await readJson(res);
    if (res.ok) {
      const accepted = AcceptedResponseSchema.safeParse(json);
      if (!accepted.success) {
        throw new NotifyTransportError(
          `notification service answered ${res.status} without a notification_event_id`,
        );
      }
      return { ok: true, status: res.status, body: accepted.data };
    }

    const { error, kind } = ErrorResponseSchema.parse(json);
    return {
      ok: false,
      status: res.status,
      error: error !== undefined && NS_CODE_PATTERN.test(error) ? error : `http_${res.status}`,
      ...(kind ? { kind } : {}),
    };
  }

  private async post(
    body: string,
    correlationId?: string,
    signal?: AbortSignal,
  ): Promise<Response> {
    const token = await this.token();
    const timeout = AbortSignal.timeout(this.timeoutMs);
    try {
      return await this.fetchImpl(this.url, {
        method: 'POST',
        headers: {
          authorization: `Bearer ${token}`,
          'content-type': 'application/json',
          ...(correlationId ? { 'x-correlation-id': correlationId } : {}),
        },
        body,
        signal: signal ? AbortSignal.any([timeout, signal]) : timeout,
      });
    } catch (err) {
      throw new NotifyTransportError(`notification service request failed (${nameOf(err)})`, {
        cause: err,
      });
    }
  }

  /**
   * The provider's error is not passed on: its `details.body` holds up to 500
   * characters of Keycloak's response, and its codes and messages name Signals.
   */
  private async token(): Promise<string> {
    const result = await this.tokens.getToken();
    if (result.success) return result.value;

    const status = result.error.details?.['status'];
    if (typeof status !== 'number') {
      throw new NotifyTransportError(
        result.error.code === 'SIGNALSTACK_TIMEOUT'
          ? 'token request timed out'
          : 'token request failed',
      );
    }
    if (status >= 400 && status < 500) throw new NotifyTokenRefusedError(status);
    throw new NotifyTransportError(`token request failed with status ${status}`);
  }
}

function nameOf(err: unknown): string {
  return err instanceof Error ? err.name : 'unknown error';
}

/** Reads the body as JSON whatever its content type; a body that is not JSON reads as `null`. */
async function readJson(res: Response): Promise<unknown> {
  let text: string;
  try {
    text = await res.text();
  } catch (err) {
    throw new NotifyTransportError(`notification service reply unreadable (${nameOf(err)})`, {
      cause: err,
    });
  }
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
