/** Contract for sending events to notification-service, in the notification-client package. */

import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

export type NotifyPriority = 'urgent' | 'normal' | 'bulk';

/** Who NS blames for a refusal: the request, or NS or caller setup. */
export type NotifyErrorKind = 'caller' | 'configuration';

export interface NotifyAttachment {
  filename: string;
  contentType: string;
  /** Base64-encoded file contents. */
  data: string;
}

export interface NotifyEvent {
  event_type: string;
  to: { email?: string; phone?: string };
  /** Never log these values. */
  variables: Record<string, string | number | boolean>;
  /** Defaults to `normal`. */
  priority?: NotifyPriority;
  /** NS replays the first answer for a repeated key instead of sending again. */
  idempotency_key?: string;
  correlation_id?: string;
  cc?: string[];
  reply_to?: string;
  attachments?: NotifyAttachment[];
}

/** NS's verdict: 202 accepted, 200 replay of the same key, or a refusal. */
export type NotifyResult =
  | { ok: true; status: number; body: { notification_event_id: string; correlation_id: string } }
  | {
      ok: false;
      status: number;
      /** NS's `error` code, or `http_<status>` when the body has none or only a human title. */
      error: string;
      kind?: NotifyErrorKind;
    };

export interface NotifySendOptions {
  /** Aborts the request, e.g. when the caller's overall time limit runs out. */
  signal?: AbortSignal;
}

/**
 * No verdict was reached: network failure, timeout, or Keycloak unavailable.
 * The message never holds a token, secret, Keycloak body, address or variable value.
 */
export class NotifyTransportError extends UpstreamError {
  constructor(message: string, options?: { cause?: unknown }) {
    super(message, { code: 'NOTIFY_TRANSPORT_FAILED', ...options });
  }
}

/**
 * Keycloak refused the client credentials with a 4xx (e.g. `invalid_client`).
 * A configuration problem, so retrying does not help. Keycloak's body is never kept.
 */
export class NotifyTokenRefusedError extends ConfigError {
  readonly status: number;

  constructor(status: number) {
    super(`token request refused with status ${status}`, {
      code: 'NOTIFY_TOKEN_REFUSED',
      details: { status },
    });
    this.status = status;
  }
}

/**
 * The notification-service settings are not set, so nothing was sent.
 * A configuration problem, so retrying does not help.
 */
export class NotifyNotConfiguredError extends ConfigError {
  constructor() {
    super('notification-service settings are not set', { code: 'NOTIFY_NOT_CONFIGURED' });
  }
}

/** Why `send()` reached no verdict from NS. */
export type NotifySendError =
  NotifyTokenRefusedError | NotifyNotConfiguredError | NotifyTransportError;

export abstract class NotificationClientBase {
  /**
   * Sends one event and returns NS's verdict; what a refusal means is the caller's decision.
   *
   * @returns NS's verdict, or a {@link NotifySendError} when no verdict was reached.
   */
  abstract send(
    event: NotifyEvent,
    options?: NotifySendOptions,
  ): Promise<Result<NotifyResult, NotifySendError>>;
}
