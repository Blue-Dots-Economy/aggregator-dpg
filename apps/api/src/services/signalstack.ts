/**
 * Lazy SignalStack writer factory for the API process (`@aggregator-dpg/api`).
 *
 * Returns a singleton HttpSignalStackWriter when SIGNALSTACK_BASE_URL and the
 * credential for SIGNALSTACK_AUTH_MODE are set, else `null`. On `null`,
 * callers skip the push without logging.
 *
 * Tests inject a fake via `_setSignalStackWriter`.
 */

import type { FastifyRequest } from 'fastify';
import type { SignalStackWriterBase } from '@aggregator-dpg/signalstack-writer/interface';
import { HttpSignalStackWriter } from '@aggregator-dpg/signalstack-writer/http';
import { KeycloakClientCredentialsTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { StaticBearerTokenProvider } from '@aggregator-dpg/signalstack-writer/static-token-provider';
import { config } from '../config.js';
import { logger } from '../logger.js';

let writer: SignalStackWriterBase | null | undefined;
/** True when a test injected the writer; {@link getRequestSignalStackWriter} then returns it as is. */
let injected = false;

export function getSignalStackWriter(): SignalStackWriterBase | null {
  if (writer !== undefined) return writer;
  const baseUrl = config.SIGNALSTACK_BASE_URL;
  if (!baseUrl) {
    writer = null;
    return null;
  }
  if (config.SIGNALSTACK_AUTH_MODE === 'bearer') {
    const clientId = config.SIGNALSTACK_CLIENT_ID;
    const clientSecret = config.SIGNALSTACK_CLIENT_SECRET;
    const keycloakUrl = process.env.KEYCLOAK_URL;
    // Signals may trust a different realm from this app's users; defaults to KEYCLOAK_REALM.
    const keycloakRealm = process.env.SIGNALSTACK_KEYCLOAK_REALM || process.env.KEYCLOAK_REALM;
    if (!clientId || !clientSecret || !keycloakUrl || !keycloakRealm) {
      logger.warn({
        status: 'warn',
        sub: 'signalstack.init',
        message:
          'SIGNALSTACK_AUTH_MODE=bearer requires SIGNALSTACK_CLIENT_ID, SIGNALSTACK_CLIENT_SECRET, ' +
          'KEYCLOAK_URL, and SIGNALSTACK_KEYCLOAK_REALM (or KEYCLOAK_REALM) — push disabled',
      });
      writer = null;
      return null;
    }
    writer = new HttpSignalStackWriter({
      baseUrl,
      tokenProvider: new KeycloakClientCredentialsTokenProvider({
        baseUrl: keycloakUrl,
        realm: keycloakRealm,
        clientId,
        clientSecret,
      }),
      timeoutMs: config.SIGNALSTACK_TIMEOUT_MS,
    });
    return writer;
  }

  const apiKey = config.SIGNALSTACK_ADMIN_KEY;
  if (!apiKey) {
    logger.warn({
      status: 'warn',
      sub: 'signalstack.init',
      message: 'SIGNALSTACK_BASE_URL set but SIGNALSTACK_ADMIN_KEY missing — push disabled',
    });
    writer = null;
    return null;
  }
  writer = new HttpSignalStackWriter({
    baseUrl,
    apiKey,
    timeoutMs: config.SIGNALSTACK_TIMEOUT_MS,
  });
  return writer;
}

/**
 * The Signals writer for one signed-in request: it sends the request's own
 * bearer token, so Signals checks that user's access.
 *
 * Returns the service writer when `SIGNALSTACK_FORWARD_USER_TOKEN` is off, and
 * `null` when Signals is not configured. A request without a bearer token gets
 * a writer whose calls fail with `SIGNALSTACK_TOKEN_MISSING`; it never falls
 * back to the service credential.
 *
 * @param req - The authenticated request being served.
 */
export function getRequestSignalStackWriter(req: FastifyRequest): SignalStackWriterBase | null {
  const service = getSignalStackWriter();
  if (!service || injected || !config.SIGNALSTACK_FORWARD_USER_TOKEN) return service;
  const baseUrl = config.SIGNALSTACK_BASE_URL;
  if (!baseUrl) return null;
  const header = req.headers.authorization ?? '';
  const token = header.startsWith('Bearer ') ? header.slice('Bearer '.length) : '';
  return new HttpSignalStackWriter({
    baseUrl,
    tokenProvider: new StaticBearerTokenProvider(token),
    timeoutMs: config.SIGNALSTACK_TIMEOUT_MS,
  });
}

/**
 * Test helper; injects a fake, or null to disable. {@link getRequestSignalStackWriter} returns it too.
 * `undefined` clears the cached writer, so the next call builds it from the config.
 */
export function _setSignalStackWriter(w: SignalStackWriterBase | null | undefined): void {
  writer = w;
  injected = w !== null && w !== undefined;
}
