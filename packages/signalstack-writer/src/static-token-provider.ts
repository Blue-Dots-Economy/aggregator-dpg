/**
 * Token provider that hands back one bearer token it was given, in the
 * signalstack-writer package. The API uses it to call Signals with the
 * signed-in user's own access token for one request.
 */

import { AuthError } from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

import { SignalStackTokenProviderBase } from './interface.js';

/**
 * Returns a fixed bearer token, such as the access token of the request being
 * served.
 *
 * It cannot refresh the token, so {@link invalidate} does nothing: a `401`
 * from Signals fails the call and never falls back to a service token.
 */
export class StaticBearerTokenProvider extends SignalStackTokenProviderBase {
  private readonly token: string;

  /** @param token - The bearer token to send, without the `Bearer ` prefix. */
  constructor(token: string) {
    super();
    this.token = token.trim();
  }

  /** @returns ok(token), or err with `SIGNALSTACK_TOKEN_MISSING` when the token is empty. */
  override async getToken(): Promise<Result<string, BaseError>> {
    if (!this.token) {
      return err(
        new AuthError('no bearer token to forward to Signals', {
          code: 'SIGNALSTACK_TOKEN_MISSING',
        }),
      );
    }
    return ok(this.token);
  }

  /** Does nothing; the token cannot be replaced. */
  override invalidate(): void {}
}
