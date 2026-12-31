/**
 * Display helpers for the Exchange pages.
 *
 * @module apps/web/src/lib/exchange-packs
 */

const PACK_URL = /\/schemas\/([^/]+)\/([^/]+)\/([^/]+)\//;

/** `event.actor` value for a change made by the other exchange. */
export const PEER_ACTOR = 'peer';

/** `event.actor` value for what the sync decided on its own. */
export const SYNC_ACTOR = 'sync';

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

/**
 * What makes a pack the same schema on two exchanges: network, domain, item
 * type and version (the item type's own `_1.0` suffix, or the path segment after
 * it). The host is not part of it.
 */
function packIdentity(url: string): string {
  const m = PACK_URL.exec(url);
  if (!m) return url;
  const version = /\/schemas\/[^/]+\/[^/]+\/[^/]+\/([^/]+)\//.exec(url)?.[1] ?? '';
  return [m[1], m[2], m[3], version].join('/');
}

/**
 * Finds our schema that is the same as one of the other exchange's packs.
 *
 * @param pack - The other exchange's pack URL.
 * @param ownSchemas - Our schema URLs.
 * @returns Our schema with the same network, domain, item type and version, or undefined when there is none.
 */
export function sameSchemaHere(pack: string, ownSchemas: readonly string[]): string | undefined {
  const id = packIdentity(pack);
  return ownSchemas.find((s) => packIdentity(s) === id);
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
 * pending or was withdrawn, or an answer to an incoming one, and it was not delivered.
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
    (r.direction === 'outgoing' && (r.state === 'pending' || r.state === 'withdrawn')) ||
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

/** The projection TTL the Adapter uses when none is given, in seconds. */
export const DEFAULT_PROJECTION_TTL = 7200;

/**
 * Reads a projection TTL typed in seconds.
 *
 * @param raw - The input text.
 * @returns The positive whole number, or null when the text is anything else.
 */
export function parseProjectionTtl(raw: string): number | null {
  const s = raw.trim();
  if (!/^[1-9]\d*$/.test(s)) return null;
  const n = Number(s);
  return Number.isSafeInteger(n) ? n : null;
}

/** `provider` → `Provider`, `job_posting` → `Job posting`. */
function humanise(word: string): string {
  const spaced = word.replaceAll(/[_-]+/g, ' ').trim();
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** A trailing `_1.0` on an item type is its version. */
const EMBEDDED_VERSION = /^(.*?)_(\d+(?:\.\d+)*)$/;

/**
 * A readable name for a schema pack: domain, item type and version, e.g.
 * `Provider · Job posting 1.0`. The version is the one in the item type
 * (`job_posting_1.0`) or else the path's last segment. A URL that is not a
 * pack URL is returned unchanged.
 *
 * @param url - The pack URL.
 * @returns The label.
 */
export function packLabel(url: string): string {
  const m = PACK_URL.exec(url);
  if (!m) return url;
  const domain = m[2] ?? '';
  const item = m[3] ?? '';
  const tail = /\/schemas\/[^/]+\/[^/]+\/[^/]+\/([^/]+)\//.exec(url)?.[1];
  const embedded = EMBEDDED_VERSION.exec(item);
  const name = humanise(embedded ? (embedded[1] ?? item) : item);
  const version = embedded ? embedded[2] : tail;
  const suffix = version ? ` ${version}` : '';
  return `${humanise(domain)} · ${name}${suffix}`;
}

/**
 * The last path segment of a file address, for showing instead of the whole URL.
 *
 * @param url - The mapping file's address.
 * @returns The file name, or the input when it has no path.
 */
export function fileName(url: string): string {
  const path = url.split(/[?#]/)[0] ?? url;
  const last = path.split('/').filter(Boolean).at(-1);
  return last ?? url;
}

/**
 * A long key fingerprint as its first 6 and last 4 characters.
 *
 * @param fingerprint - The full value.
 * @returns The shortened form; a value of 14 characters or fewer is returned as is.
 */
export function shortFingerprint(fingerprint: string): string {
  return fingerprint.length <= 14
    ? fingerprint
    : `${fingerprint.slice(0, 6)}…${fingerprint.slice(-4)}`;
}

/** A duration in the largest unit that divides it evenly. */
export interface TtlParts {
  unit: 'day' | 'hour' | 'minute' | 'second';
  count: number;
}

/**
 * Splits seconds into whole days, hours, minutes or seconds, whichever is the
 * largest unit that leaves no remainder.
 *
 * @param seconds - A TTL in seconds.
 * @returns The unit and how many of it.
 */
/** Seconds in each unit a keep time can be entered in. */
export const TTL_UNIT_SECONDS: Readonly<Record<TtlParts['unit'], number>> = {
  second: 1,
  minute: 60,
  hour: 3600,
  day: 86400,
};

export function ttlParts(seconds: number): TtlParts {
  const units: Array<[TtlParts['unit'], number]> = [
    ['day', 86400],
    ['hour', 3600],
    ['minute', 60],
  ];
  for (const [unit, size] of units) {
    if (seconds >= size && seconds % size === 0) return { unit, count: seconds / size };
  }
  return { unit: 'second', count: seconds };
}

/** How an event of the history reads and looks. */
export interface EventKind {
  /** The `console.exchange.timeline.*` message key. */
  key: string;
  icon: 'send' | 'check' | 'x' | 'edit' | 'pause' | 'refresh' | 'trending' | 'message';
  tone: 'blue' | 'green' | 'amber' | 'red' | 'grey';
}

const EVENT_KINDS: Readonly<Record<string, EventKind>> = {
  connect: { key: 'connect', icon: 'send', tone: 'blue' },
  request_sent: { key: 'connect', icon: 'send', tone: 'blue' },
  request_received: { key: 'request_received', icon: 'message', tone: 'blue' },
  approve: { key: 'approve', icon: 'check', tone: 'green' },
  approved: { key: 'approve', icon: 'check', tone: 'green' },
  accepted_received: { key: 'accepted_received', icon: 'check', tone: 'green' },
  reject: { key: 'reject', icon: 'x', tone: 'red' },
  rejected: { key: 'reject', icon: 'x', tone: 'red' },
  denied_received: { key: 'denied_received', icon: 'x', tone: 'red' },
  mappings: { key: 'mappings', icon: 'edit', tone: 'blue' },
  suspend: { key: 'suspend', icon: 'pause', tone: 'amber' },
  resume: { key: 'resume', icon: 'refresh', tone: 'green' },
  remove: { key: 'remove', icon: 'x', tone: 'red' },
  delete: { key: 'remove', icon: 'x', tone: 'red' },
  withdraw: { key: 'withdraw', icon: 'x', tone: 'amber' },
  withdrawn_received: { key: 'withdrawn_received', icon: 'x', tone: 'amber' },
  resend: { key: 'resend', icon: 'send', tone: 'blue' },
  publish: { key: 'publish', icon: 'trending', tone: 'green' },
  sync: { key: 'sync', icon: 'refresh', tone: 'blue' },
  schema_changed: { key: 'schema_changed', icon: 'refresh', tone: 'blue' },
  sync_paused: { key: 'sync_paused', icon: 'pause', tone: 'red' },
  sync_resumed: { key: 'sync_resumed', icon: 'check', tone: 'green' },
};

/**
 * Looks up how a history action is worded and drawn.
 *
 * @param action - The raw `event.action`.
 * @returns The kind, or null for an action this page does not know (show it humanised).
 */
export function eventKind(
  action: string,
  grantedPacks?: readonly string[] | null,
): EventKind | null {
  // The Adapter records the other exchange's answer as accepted_received either
  // way; a refusal grants no packs.
  if (action === 'accepted_received' && grantedPacks !== undefined && !grantedPacks?.length) {
    return EVENT_KINDS.denied_received ?? null;
  }
  return EVENT_KINDS[action] ?? null;
}

/**
 * An internal action name as plain words: `accepted_received` → `Accepted received`.
 *
 * @param action - The raw action.
 * @returns The humanised text.
 */
export function humaniseAction(action: string): string {
  return humanise(action);
}

/** The actions that mean the other exchange is connected, in order of preference. */
const CONNECTED_ACTIONS: ReadonlyArray<readonly string[]> = [
  ['accepted_received', 'approve', 'approved'],
  ['connect'],
];

/**
 * When the connection first worked: the earliest successful accept or approve,
 * or failing that the earliest successful connect.
 *
 * @param events - The exchange's history.
 * @returns An ISO timestamp, or null when no such event exists.
 */
export function connectedSince(
  events: ReadonlyArray<{
    action: string;
    result: string;
    time: string;
    schemaPacks?: readonly string[] | null | undefined;
  }>,
): string | null {
  for (const actions of CONNECTED_ACTIONS) {
    const times = events
      .filter((e) => actions.includes(e.action) && e.result === 'ok')
      // A refusal is also recorded as accepted_received, with no packs granted.
      .filter((e) => e.action !== 'accepted_received' || (e.schemaPacks?.length ?? 0) > 0)
      .map((e) => e.time)
      .filter((t) => !Number.isNaN(new Date(t).getTime()))
      .sort((a, b) => new Date(a).getTime() - new Date(b).getTime());
    if (times[0]) return times[0];
  }
  return null;
}
