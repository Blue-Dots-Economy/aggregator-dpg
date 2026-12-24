/**
 * Dashboard service for the web app.
 *
 * Reads the aggregator dashboard (rollup and participant rows) through the
 * BFF. Signals scopes every read to the caller's org, so this service does
 * no ownership filtering.
 */

import { z } from 'zod';
import { apiErrorMessage } from '../lib/api-error';
import { parseResponseBody } from '../lib/response-shape-error';
import { jsonFetch } from './http';

/** Verification tab of the participant list. */
export type VerificationTab = 'all' | 'needs_review' | 'verified';

/** How a participant joined: bulk upload, a registration link, or self sign-up. */
export type OnboardedVia = 'bulk' | 'link' | 'self';

/** Every {@link OnboardedVia} value, in the order the filter lists them. */
export const ONBOARDED_VIA: readonly OnboardedVia[] = ['bulk', 'link', 'self'];

/**
 * Query for the aggregator dashboard.
 *
 * Omit `status` to get full by-status counts and an unfiltered list.
 */

export interface DashboardQuery {
  domain?: string;
  page?: number;
  limit?: number;
  status?: string;
  /**
   * Server-side lifecycle filter for the participant list. Omit it to get
   * the default draft + live set.
   */
  lifecycle?: 'draft' | 'live';
  /** Verification tab; omit it for every profile. */
  verification?: VerificationTab;
  /** First joining day, `YYYY-MM-DD`, inclusive. */
  joinedOnFrom?: string;
  /** Last joining day, `YYYY-MM-DD`, inclusive. */
  joinedOnTo?: string;
  /** How the participants joined; empty or absent for every way. */
  onboardedVia?: readonly OnboardedVia[];
  /**
   * When true, Signals bypasses the rollup cache and recomputes.
   * Set it only for user-initiated refreshes.
   */
  refresh?: boolean;
}

// The dashboard payload is Signals' own, forwarded unchanged by the API. The
// schemas require only the fields this app reads and keep every other key.

/** Pre-computed participant and action counts for one domain. */
export const DashboardRollupSchema = z
  .object({
    total_items: z.number(),
    complete_profiles: z.number(),
    by_status: z.record(z.string(), z.number()),
    has_applications: z.number().optional(),
    by_initiated_action_status: z.record(z.string(), z.number()).optional(),
    by_received_action_status: z.record(z.string(), z.number()).optional(),
    total_users: z.number().optional(),
    avg_items_per_user: z.number().optional(),
    avg_actions_per_user: z.number().optional(),
    mode_wise_counts: z.record(z.string(), z.number()).optional(),
  })
  .loose();
export type DashboardRollup = z.infer<typeof DashboardRollupSchema>;

/** Per-domain slice of the dashboard payload: rollup and paginated items. */
export const DashboardDomainSliceSchema = z
  .object({
    rollup: DashboardRollupSchema,
    /** One row per item. */
    items: z.array(z.record(z.string(), z.unknown())),
    total_matching: z.number(),
    next_cursor: z.string().nullable(),
  })
  .loose();
export type DashboardDomainSlice = z.infer<typeof DashboardDomainSliceSchema>;

/** Signals metadata about the cached rollup, used for the "last updated" hint. */
export const DashboardMetadataSchema = z
  .object({
    /** `null` until Signals has computed the rollup. */
    last_computed_at: z.string().nullish(),
    ttl_seconds: z.number().optional(),
    refreshed: z.boolean().optional(),
  })
  .loose();
export type DashboardMetadata = z.infer<typeof DashboardMetadataSchema>;

/** Full dashboard payload, with every domain keyed by id in `by_domain`. */
export const DashboardPageSchema = z
  .object({
    by_domain: z.record(z.string(), DashboardDomainSliceSchema),
    metadata: DashboardMetadataSchema,
  })
  .loose();
export type DashboardPage = z.infer<typeof DashboardPageSchema>;

/**
 * Lifecycle bucket a dashboard row can be in.
 *
 * The API accepts all four; the dashboard dropdown offers only `draft` and `live`.
 */
export type LifecycleFilter = 'draft' | 'live' | 'paused' | 'account_only';

/** Query for the dashboard CSV export. Only `status` is supported as a filter. */
export interface DashboardExportQuery {
  domain?: string;
  status?: string;
}

/**
 * Result of a dashboard CSV download.
 *
 * `filename` comes from the `Content-Disposition` header, or a default.
 */
export interface DashboardExportResult {
  blob: Blob;
  filename: string;
  /**
   * Number of requested rows the API withheld, from `X-Export-Skipped-Count`.
   *
   * Set only by the profile export, which drops item ids that are not this
   * aggregator's. `undefined` when the header is absent.
   */
  skippedCount?: number;
}

/**
 * Bulk action request for selected dashboard rows.
 * The BFF checks `action` against its allowlist.
 */
export interface DashboardBulkActionInput {
  action: string;
  domain: string;
  ids: string[];
}

/** The ack of `POST /api/dashboard/actions`: how many ids were accepted. */
const DashboardBulkActionResultSchema = z.object({ accepted: z.number().int().nonnegative() });

export type DashboardBulkActionResult = z.infer<typeof DashboardBulkActionResultSchema>;

export interface DashboardService {
  /**
   * Fetches the aggregator dashboard payload.
   *
   * @param query - Domain (required), filters and paging.
   * @returns The dashboard page.
   * @throws {Error} If `domain` is missing or the request fails.
   */
  dashboard(query?: DashboardQuery): Promise<DashboardPage>;
  /**
   * Downloads the dashboard as a CSV file.
   *
   * Pass the result to {@link triggerCsvDownload} to save it. Columns come from Signals as-is.
   *
   * @param query - Domain (required) and optional status filter.
   * @returns The CSV blob and filename.
   * @throws {Error} If `domain` is missing or the request fails.
   */
  dashboardExport(query?: DashboardExportQuery): Promise<DashboardExportResult>;
  /**
   * Submits a bulk action (e.g. `trigger_callback`) for the selected rows.
   *
   * Delivery is asynchronous and currently stubbed.
   *
   * @param input - Action name, domain and row ids.
   * @returns The 202 acknowledgement.
   * @throws {Error} If an input is missing or the request fails.
   * @throws {ResponseShapeError} If the acknowledgement has the wrong shape.
   */
  dashboardBulkAction(input: DashboardBulkActionInput): Promise<DashboardBulkActionResult>;
  /**
   * Downloads decrypted profile data for the selected items as a CSV file.
   *
   * Ids that are not this aggregator's are dropped; `skippedCount` reports how many.
   *
   * @param input - Domain and item ids.
   * @returns The CSV blob, filename and optional skipped count.
   * @throws {Error} If an input is missing or the request fails.
   */
  dashboardExportProfiles(input: {
    domain: string;
    itemIds: string[];
  }): Promise<DashboardExportResult>;
}

class HttpDashboardService implements DashboardService {
  async dashboard(query?: DashboardQuery): Promise<DashboardPage> {
    const params = new URLSearchParams();
    // Domain is required and has no default; it comes from the network config.
    if (!query?.domain) throw new Error('dashboard query requires `domain`');
    params.set('domain', query.domain);
    if (query?.page !== undefined) params.set('page', String(query.page));
    if (query?.limit !== undefined) params.set('limit', String(query.limit));
    // No `status` means the full rollup and an unfiltered list.
    if (query?.status) params.set('status', query.status);
    if (query?.lifecycle) params.set('lifecycle', query.lifecycle);
    if (query?.verification) params.set('verification', query.verification);
    if (query?.joinedOnFrom) params.set('joined_on_from', query.joinedOnFrom);
    if (query?.joinedOnTo) params.set('joined_on_to', query.joinedOnTo);
    if (query?.onboardedVia?.length) params.set('onboarded_via', query.onboardedVia.join(','));
    if (query?.refresh) params.set('refresh', 'true');
    const url = `/api/dashboard?${params.toString()}`;
    return jsonFetch(url, DashboardPageSchema);
  }

  async dashboardExport(query?: DashboardExportQuery): Promise<DashboardExportResult> {
    const params = new URLSearchParams();
    if (!query?.domain) throw new Error('dashboardExport query requires `domain`');
    params.set('domain', query.domain);
    if (query?.status) params.set('status', query.status);
    const url = `/api/dashboard/export?${params.toString()}`;
    const res = await fetch(url, {
      method: 'GET',
      headers: { accept: 'text/csv' },
      credentials: 'same-origin',
    });
    if (!res.ok) {
      throw new Error(await apiErrorMessage(res, `dashboard export failed: ${res.status}`));
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') ?? '';
    const filename =
      parseFilenameFromContentDisposition(disposition) ?? defaultExportFilename(query);
    return { blob, filename };
  }

  async dashboardExportProfiles(input: {
    domain: string;
    itemIds: string[];
  }): Promise<DashboardExportResult> {
    if (!input.domain) throw new Error('dashboardExportProfiles requires `domain`');
    if (!input.itemIds.length)
      throw new Error('dashboardExportProfiles requires at least one item id');
    const res = await fetch('/api/dashboard/export/profiles', {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'text/csv' },
      credentials: 'same-origin',
      body: JSON.stringify({ item_ids: input.itemIds, domain: input.domain }),
    });
    if (!res.ok) {
      throw new Error(await apiErrorMessage(res, `profile export failed: ${res.status}`));
    }
    const blob = await res.blob();
    const disposition = res.headers.get('content-disposition') ?? '';
    const filename =
      parseFilenameFromContentDisposition(disposition) ?? `profiles-${input.domain}.csv`;
    // A missing, empty or non-numeric header means no count, not zero.
    // `Number(null)` and `Number('')` are 0, so guard before converting.
    const rawHeader = res.headers.get('x-export-skipped-count')?.trim();
    const rawSkipped = rawHeader ? Number(rawHeader) : Number.NaN;
    const skippedCount = Number.isInteger(rawSkipped) && rawSkipped >= 0 ? rawSkipped : undefined;
    return { blob, filename, ...(skippedCount === undefined ? {} : { skippedCount }) };
  }

  async dashboardBulkAction(input: DashboardBulkActionInput): Promise<DashboardBulkActionResult> {
    if (!input.action) throw new Error('dashboardBulkAction requires `action`');
    if (!input.domain) throw new Error('dashboardBulkAction requires `domain`');
    if (input.ids.length === 0) throw new Error('dashboardBulkAction requires at least one id');
    const res = await fetch('/api/dashboard/actions', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      credentials: 'same-origin',
      body: JSON.stringify(input),
    });
    if (!res.ok) {
      throw new Error(await apiErrorMessage(res, `bulk action failed: ${res.status}`));
    }
    return parseResponseBody(res, '/api/dashboard/actions', DashboardBulkActionResultSchema);
  }
}
export const dashboardService: DashboardService = new HttpDashboardService();

/**
 * Triggers a browser download for a CSV blob.
 *
 * Does nothing during server rendering.
 *
 * @param result - The CSV blob and filename to save.
 */
export function triggerCsvDownload(result: DashboardExportResult): void {
  if (typeof window === 'undefined' || typeof document === 'undefined') return;
  const url = URL.createObjectURL(result.blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = result.filename;
  a.style.display = 'none';
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/**
 * Reads the RFC 6266 `filename*=charset'lang'value` parameter.
 *
 * Uses index lookups instead of a single regex so a hostile header cannot
 * cause super-linear backtracking.
 *
 * @param header - The raw `Content-Disposition` header value.
 * @returns The decoded filename, or `null` when the parameter is absent,
 *   truncated, or not valid percent-encoding.
 */
function parseEncodedFilename(header: string): string | null {
  const starKey = /filename\*\s*=/i.exec(header);
  if (!starKey) return null;

  const afterKey = header.slice(starKey.index + starKey[0].length);
  const quoted = afterKey.indexOf("''");
  if (quoted === -1) return null;

  const rest = afterKey.slice(quoted + 2);
  const end = rest.indexOf(';');
  const value = (end === -1 ? rest : rest.slice(0, end)).trim();
  if (!value) return null;

  try {
    return decodeURIComponent(value);
  } catch {
    // Malformed percent-encoding; the caller falls back to the plain form.
    return null;
  }
}

/**
 * Extracts the filename from a `Content-Disposition` header.
 *
 * @param header - The raw header value.
 * @returns The filename, or `null` if absent or malformed.
 */
function parseFilenameFromContentDisposition(header: string): string | null {
  if (!header) return null;
  // Prefer the encoded `filename*` form, then plain `filename=`.
  const encoded = parseEncodedFilename(header);
  if (encoded !== null) return encoded;
  const plain = /filename\s*=\s*"?([^";]+)"?/i.exec(header);
  return plain && plain[1] ? plain[1].trim() : null;
}

/**
 * Default export filename when the BFF sends no `Content-Disposition`.
 *
 * Matches the API's format.
 */
function defaultExportFilename(query?: DashboardExportQuery): string {
  const status = (query?.status ?? 'all').replace(/[^a-z0-9_]/gi, '_').slice(0, 32);
  const date = new Date().toISOString().slice(0, 10);
  return `aggregator-dashboard-${status}-${date}.csv`;
}
