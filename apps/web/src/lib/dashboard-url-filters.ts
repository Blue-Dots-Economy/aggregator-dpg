/**
 * Dashboard filters kept in the page URL, so a reload, a shared link and back/forward restore them.
 *
 * Part of the web portal (`apps/web`). Values read from the URL are checked here and a bad one is
 * dropped, so it never reaches the dashboard request.
 */

/** A profile-status value the filters offer. */
export type ProfileStatus = 'draft' | 'live';

/** The order the profile statuses are shown and stored in. */
export const PROFILE_STATUSES: readonly ProfileStatus[] = ['live', 'draft'];

/** The list filters; empty lists and empty strings mean no limit. */
export interface DashboardFilterValue {
  /** Lifecycle statuses (signalstack `rollup.by_status` keys). */
  statuses: readonly string[];
  profileStatuses: readonly ProfileStatus[];
  /** Joined on or after this day, `YYYY-MM-DD`. */
  from: string;
  /** Joined on or before this day, `YYYY-MM-DD`. */
  to: string;
}

/** No filter. */
export const NO_FILTERS: DashboardFilterValue = {
  statuses: [],
  profileStatuses: [],
  from: '',
  to: '',
};

/** The URL parameter that holds each filter. */
export const FILTER_PARAMS = {
  status: 'status',
  lifecycle: 'lifecycle',
  from: 'joined_from',
  to: 'joined_to',
} as const;

const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

/** Earliest year a joining date may have; a date picker passes through years like 0202 while a year is typed. */
const MIN_JOIN_YEAR = 1900;

/**
 * Tells whether `raw` is a complete joining day: a real calendar day in `YYYY-MM-DD` form.
 *
 * @param raw - The value of a date input or a URL parameter.
 */
export function isJoinDay(raw: string | null): raw is string {
  if (!raw || !ISO_DAY.test(raw)) return false;
  const day = new Date(`${raw}T00:00:00Z`);
  return (
    !Number.isNaN(day.getTime()) &&
    day.toISOString().slice(0, 10) === raw &&
    day.getUTCFullYear() >= MIN_JOIN_YEAR
  );
}

/** The values of a comma list that appear in `known`, in the order of `known`. */
function pick<T extends string>(raw: string | null, known: readonly T[]): T[] {
  const asked = raw ? raw.split(',') : [];
  return known.filter((value) => asked.includes(value));
}

/**
 * Reads the filters from the URL, dropping any value that is not valid.
 *
 * @param params - The page's search params.
 * @param knownStatuses - The statuses the network reports, in display order; `undefined` until known.
 * @returns The filters, and whether the status list waits for the known statuses.
 */
export function parseUrlFilters(
  params: Pick<URLSearchParams, 'get'>,
  knownStatuses: readonly string[] | undefined,
): { filters: DashboardFilterValue; statusPending: boolean } {
  const rawStatus = params.get(FILTER_PARAMS.status);
  const statusPending = Boolean(rawStatus) && knownStatuses === undefined;
  const rawFrom = params.get(FILTER_PARAMS.from);
  const rawTo = params.get(FILTER_PARAMS.to);
  let from = isJoinDay(rawFrom) ? rawFrom : '';
  let to = isJoinDay(rawTo) ? rawTo : '';
  if (from && to && from > to) {
    from = '';
    to = '';
  }
  return {
    filters: {
      statuses: pick(rawStatus, knownStatuses ?? []),
      profileStatuses: pick(params.get(FILTER_PARAMS.lifecycle), PROFILE_STATUSES),
      from,
      to,
    },
    statusPending,
  };
}

/**
 * Writes the filters into a copy of the URL params; an empty filter removes its param.
 *
 * @param params - The page's current search params; other params are kept.
 * @param filters - The filters to store.
 */
export function writeUrlFilters(
  params: URLSearchParams,
  filters: DashboardFilterValue,
): URLSearchParams {
  const next = new URLSearchParams(params);
  const set = (key: string, value: string) => {
    if (value) next.set(key, value);
    else next.delete(key);
  };
  set(FILTER_PARAMS.status, filters.statuses.join(','));
  set(FILTER_PARAMS.lifecycle, filters.profileStatuses.join(','));
  set(FILTER_PARAMS.from, filters.from);
  set(FILTER_PARAMS.to, filters.to);
  return next;
}
