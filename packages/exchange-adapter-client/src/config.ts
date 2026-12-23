/**
 * Exchange Adapter env fields, in the exchange-adapter-client package.
 *
 * Spread into the api `ConfigSchema`. The Adapter is optional: without
 * `EXCHANGE_ADAPTER_URL` the exchange routes answer 404.
 *
 * @module @aggregator-dpg/exchange-adapter-client/config
 */

import { z } from 'zod';

/** Treats a blank value as unset, since env templates and Helm render an unset value as `""`. */
function blankAsUnset<T extends z.ZodType>(schema: T) {
  return z.preprocess((value) => (value === '' ? undefined : value), schema.optional());
}

/**
 * Per-attempt timeout default. A connect call makes the Adapter fetch and verify
 * the other exchange's descriptor (its own client waits up to 15 s) and then deliver
 * the signed request, so the default leaves room for both.
 */
const DEFAULT_TIMEOUT_MS = 30_000;

/** Retries after the first attempt. One keeps the console from waiting through repeated timeouts. */
const DEFAULT_RETRIES = 1;

/** Largest retry count accepted; each retry can wait a full timeout. */
const MAX_RETRIES = 3;

/** First backoff in ms; it doubles per retry. */
const DEFAULT_BACKOFF_MS = 200;

/** Exchange Adapter env fields. */
export const exchangeAdapterConfigFields = {
  /** Base URL of the Adapter's internal port, e.g. `http://exchange-adapter:8081`. Unset turns the exchange feature off. */
  EXCHANGE_ADAPTER_URL: blankAsUnset(z.url()),
  /** Per-attempt timeout for an Adapter call. */
  EXCHANGE_ADAPTER_TIMEOUT_MS: z.coerce.number().int().positive().default(DEFAULT_TIMEOUT_MS),
  /** Retries after the first attempt, for timeouts, 429 and 5xx. */
  EXCHANGE_ADAPTER_RETRIES: z.coerce
    .number()
    .int()
    .min(0)
    .max(MAX_RETRIES)
    .default(DEFAULT_RETRIES),
  /** Base backoff between Adapter retries; doubles per retry. */
  EXCHANGE_ADAPTER_BACKOFF_MS: z.coerce.number().int().min(0).default(DEFAULT_BACKOFF_MS),
} as const;

/** The parsed Exchange Adapter settings. */
export type ExchangeAdapterConfig = z.infer<z.ZodObject<typeof exchangeAdapterConfigFields>>;
