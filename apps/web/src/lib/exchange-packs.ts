/**
 * Display helpers for the Exchange pages.
 *
 * @module apps/web/src/lib/exchange-packs
 */

const PACK_URL = /\/schemas\/([^/]+)\/([^/]+)\/([^/]+)\//;

/** `event.actor` value for a change made by the other exchange. */
export const PEER_ACTOR = 'peer';

/**
 * Shortens a schema-pack URL to `<network>/<domain>/<item type>`.
 *
 * @param url - The pack URL.
 * @returns The short form, or the URL unchanged when it does not match.
 */
export function shortPack(url: string): string {
  const m = PACK_URL.exec(url);
  return m ? `${m[1]}/${m[2]}/${m[3]}` : url;
}

/**
 * Whether an exchange id can go in a URL path segment and in an API path
 * (a host name, with an optional port).
 *
 * @param id - The raw segment.
 * @returns True for a plausible exchange id.
 */
export function isExchangeId(id: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9.:_-]{0,252}$/.test(id);
}

/** Request ids are UUIDs. */
const REQUEST_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Whether a request id has the UUID shape the Adapter uses.
 *
 * @param id - The raw segment.
 * @returns True for a UUID.
 */
export function isRequestId(id: string): boolean {
  return REQUEST_ID.test(id);
}

/**
 * Whether a request can be sent again: an outgoing request that is still
 * pending, or an answer to an incoming one, and it was not delivered.
 *
 * @param r - The request's direction, state and delivery fields.
 * @returns True when the Resend button applies.
 */
export function canResend(r: {
  direction: string;
  state: string;
  deliveredAt?: string | undefined;
  deliveryError?: string | undefined;
}): boolean {
  const sendable =
    (r.direction === 'outgoing' && r.state === 'pending') ||
    (r.direction === 'incoming' && (r.state === 'granted' || r.state === 'denied'));
  return sendable && (Boolean(r.deliveryError) || !r.deliveredAt);
}

/** The part of next-intl's formatter {@link formatTime} uses. */
interface DateFormatter {
  dateTime(value: Date, options: { dateStyle: 'medium'; timeStyle: 'short' }): string;
}

/**
 * A timestamp as a short date and time.
 *
 * @param format - next-intl's formatter.
 * @param iso - An ISO timestamp.
 * @returns The formatted text, or `iso` itself when it is not a date.
 */
export function formatTime(format: DateFormatter, iso: string): string {
  const date = new Date(iso);
  return Number.isNaN(date.getTime())
    ? iso
    : format.dateTime(date, { dateStyle: 'medium', timeStyle: 'short' });
}
