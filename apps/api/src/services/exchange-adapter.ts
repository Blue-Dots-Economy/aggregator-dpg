/**
 * Lazy Exchange Adapter client factory for the API process (`@aggregator-dpg/api`).
 *
 * Returns a singleton HttpExchangeAdapterClient when EXCHANGE_ADAPTER_URL and the
 * Keycloak client-credentials settings (SIGNALSTACK_CLIENT_ID, SIGNALSTACK_CLIENT_SECRET,
 * KEYCLOAK_URL and the realm) are set, else `null`. On `null` the `/v1/exchange`
 * routes answer 404 and the `exchange` feature flag is off.
 *
 * Tests inject a fake via `_setExchangeAdapterClient`.
 */

import type { ExchangeAdapterClientBase } from '@aggregator-dpg/exchange-adapter-client/interface';
import { HttpExchangeAdapterClient } from '@aggregator-dpg/exchange-adapter-client/http';
import { KeycloakClientCredentialsTokenProvider } from '@aggregator-dpg/signalstack-writer/keycloak-token-provider';
import { config } from '../config.js';
import { logger } from '../logger.js';

let client: ExchangeAdapterClientBase | null | undefined;

/**
 * Returns the Adapter client, built on first use.
 *
 * @returns The client, or `null` when the Adapter is not configured.
 */
export function getExchangeAdapterClient(): ExchangeAdapterClientBase | null {
  if (client !== undefined) return client;
  const baseUrl = config.EXCHANGE_ADAPTER_URL;
  if (!baseUrl) {
    client = null;
    return null;
  }
  const clientId = config.SIGNALSTACK_CLIENT_ID;
  const clientSecret = config.SIGNALSTACK_CLIENT_SECRET;
  const keycloakUrl = process.env.KEYCLOAK_URL;
  // The Adapter trusts the realm Signals trusts; defaults to KEYCLOAK_REALM.
  const keycloakRealm = process.env.SIGNALSTACK_KEYCLOAK_REALM || process.env.KEYCLOAK_REALM;
  if (!clientId || !clientSecret || !keycloakUrl || !keycloakRealm) {
    logger.warn({
      status: 'warn',
      sub: 'exchangeAdapter.init',
      message:
        'EXCHANGE_ADAPTER_URL is set but SIGNALSTACK_CLIENT_ID, SIGNALSTACK_CLIENT_SECRET, ' +
        'KEYCLOAK_URL or the realm is missing — exchange routes disabled',
    });
    client = null;
    return null;
  }
  client = new HttpExchangeAdapterClient({
    baseUrl,
    tokenProvider: new KeycloakClientCredentialsTokenProvider({
      baseUrl: keycloakUrl,
      realm: keycloakRealm,
      clientId,
      clientSecret,
    }),
    timeoutMs: config.EXCHANGE_ADAPTER_TIMEOUT_MS,
    maxRetries: config.EXCHANGE_ADAPTER_RETRIES,
    retryBaseMs: config.EXCHANGE_ADAPTER_BACKOFF_MS,
  });
  return client;
}

/** Test helper; injects a fake, `null` to disable, or `undefined` to build from the settings again. */
export function _setExchangeAdapterClient(c: ExchangeAdapterClientBase | null | undefined): void {
  client = c;
}
