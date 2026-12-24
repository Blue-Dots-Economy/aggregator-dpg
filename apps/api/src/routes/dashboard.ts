/**
 * Dashboard endpoints of the aggregator API (`@aggregator-dpg/api`).
 *
 *   GET /v1/dashboard?domain&page&limit&status
 *     Proxies signalstack's dashboard payload (rollup, paginated participants,
 *     cursor, metadata) for the caller's signalstack org.
 *
 * Authorisation: Bearer access token with the `user_id` claim.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { errorResponses } from '../errors/openapi.js';
import { requireApproved, type AuthContext } from '../services/auth/access-token.js';
import { throwIfActingError } from '../services/auth/acting.js';
import { getUserStore } from '../services/user-store/index.js';
import { getRequestSignalStackWriter, getSignalStackWriter } from '../services/signalstack.js';
import type {
  SignalStackDecryptedProfileRow,
  SignalStackOnboardedVia,
} from '@aggregator-dpg/signalstack-writer/interface';
import { buildDecryptedProfilesCsv } from '@aggregator-dpg/profile-csv';
import { httpError } from '../errors/http-error.js';
import { callerFromAuth, recordRouteCaller } from '../services/authz/index.js';
import { resolveRequestedDomain } from './served-domains-shared.js';

/**
 * Lifecycle statuses the dashboard shows. Paused and retired are excluded.
 */
const DASHBOARD_LIFECYCLE = ['draft', 'live'] as const;

/**
 * Max `item_ids` accepted by the decrypted-profile export in one call.
 *
 * Caps how many profiles one request can decrypt. Larger than any dashboard page.
 */
const EXPORT_MAX_ITEM_IDS = 1000;

/**
 * Dashboard query schema.
 *
 * `status` is only shape-checked; signalstack owns the set of valid values.
 * `domain` defaults to the first configured domain.
 */
const DashboardQuerySchema = z.object({
  domain: z.string().min(1).optional(),
  page: z.coerce.number().int().min(1).optional().default(1),
  limit: z.coerce.number().int().min(1).max(200).optional().default(50),
  status: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9_]+$/i, 'status must be alphanumeric + underscore')
    .optional(),
  /**
   * Narrows the participant list to one lifecycle, filtered and paginated upstream.
   * When absent, {@link DASHBOARD_LIFECYCLE} is used.
   */
  lifecycle: z.enum(['draft', 'live']).optional(),
  /** Verification tab, forwarded to Signals: every profile, those needing a check, or the verified ones. */
  verification: z.enum(['all', 'needs_review', 'verified']).optional(),
  joined_on_from: z.iso
    .date()
    .optional()
    .describe('First joining day, YYYY-MM-DD in India time, inclusive.'),
  joined_on_to: z.iso
    .date()
    .optional()
    .describe('Last joining day, YYYY-MM-DD in India time, inclusive.'),
  onboarded_via: z
    .string()
    .regex(
      /^(bulk|link|self)(,(bulk|link|self))*$/,
      'onboarded_via is a comma list of bulk, link, self',
    )
    .optional()
    .describe('How the participants joined: a comma list of bulk, link, self.'),
  /** Bypass signalstack's TTL cache when true. Forwarded verbatim. */
  refresh: z.coerce.boolean().optional().default(false),
});

const ONBOARDED_VIA: ReadonlySet<string> = new Set<SignalStackOnboardedVia>([
  'bulk',
  'link',
  'self',
]);

/** Splits the validated `onboarded_via` list, dropping repeats. */
function parseOnboardedVia(list: string): SignalStackOnboardedVia[] {
  const values = list.split(',').filter((v): v is SignalStackOnboardedVia => ONBOARDED_VIA.has(v));
  return [...new Set(values)];
}

/** The part of a dashboard row's verification block this route reads. */
const RowVerificationSchema = z.object({ verified_by: z.string().min(1) }).loose();

/**
 * Export query schema. A subset of {@link DashboardQuerySchema}; only `status` filters.
 * The handler checks `domain` against the network config.
 */
const DashboardExportQuerySchema = z.object({
  domain: z.string().min(1).optional(),
  status: z
    .string()
    .trim()
    .min(1)
    .max(32)
    .regex(/^[a-z0-9_]+$/i, 'status must be alphanumeric + underscore')
    .optional(),
  refresh: z.coerce.boolean().optional().default(false),
});

const ExportProfilesBodySchema = z.object({
  item_ids: z.array(z.string().min(1)).min(1).max(EXPORT_MAX_ITEM_IDS),
  domain: z.string().min(1).optional(),
});

export function registerDashboardRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  app.get(
    '/v1/dashboard',
    {
      config: { rbac: { capability: 'profiles.view' } },
      schema: {
        tags: ['dashboard'],
        summary: 'Aggregator dashboard rollup + items',
        description:
          "Proxies signalstack's pre-computed dashboard payload (rollup + paginated participants + cursor + metadata) for the caller aggregator. by_domain[<id>] contains seeker/provider slices; refresh=true bypasses the TTL cache. The 200 payload is proxied verbatim from signalstack, so no response schema is pinned (avoids a deep zod re-parse of the rollup on every reply).",
        security: [{ bearerAuth: [] }],
        querystring: DashboardQuerySchema,
        // `z.unknown()` accepts any payload, so the proxied body is sent unchanged.
        response: {
          200: z.unknown().describe('The signalstack dashboard payload, unchanged.'),
          ...errorResponses(400, 401, 403, 500, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireApprovedAuth(req);
      const log = req.log.child({
        operation: 'dashboard',
        aggregator_id: auth.userId,
      });
      const start = Date.now();

      // Validated (and defaulted) by the route's `querystring` zod schema.
      const query = req.query;
      const { page, limit, status, lifecycle, verification, refresh } = query;
      const { joined_on_from: joinedOnFrom, joined_on_to: joinedOnTo } = query;
      if (joinedOnFrom && joinedOnTo && joinedOnFrom > joinedOnTo) {
        throw httpError('SCHEMA_VALIDATION', {
          detail: 'joined_on_from must not be after joined_on_to.',
        });
      }
      const domain = await resolveRequestedDomain(auth, query.domain);

      const ss = getSignalStackWriter();
      if (!ss) {
        log.warn({ status: 'failure', sub: 'signalstack.disabled' });
        throw httpError('INTERNAL', {
          detail: 'Signalstack is not configured for this environment.',
        });
      }

      const actingOrgId = await resolveActingOrgId(auth, log);

      const result = await ss.fetchDashboard({
        actingOrgId,
        requestId: req.id,
        page,
        limit,
        ...(status ? { status } : {}),
        domain,
        // Draft + live by default; `?lifecycle=` narrows to one.
        lifecycle: lifecycle ? [lifecycle] : DASHBOARD_LIFECYCLE,
        ...(verification ? { verification } : {}),
        ...(joinedOnFrom ? { joinedOnFrom } : {}),
        ...(joinedOnTo ? { joinedOnTo } : {}),
        ...(query.onboarded_via ? { onboardedVia: parseOnboardedVia(query.onboarded_via) } : {}),
        refresh,
      });

      if (!result.success) {
        log.error({
          status: 'failure',
          sub: 'signalstack.dashboard',
          error: result.error.message,
          code: result.error.code,
        });
        throw httpError('INTERNAL', {
          detail: `Signalstack dashboard fetch failed: ${result.error.code}`,
          cause: result.error,
        });
      }

      // The payload holds every domain under `by_domain`; log the requested
      // domain's slice and forward the payload unchanged.
      const slice = result.value.by_domain[domain];
      if (slice) await addVerifierNames(slice.items, log);
      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        domain,
        page,
        limit,
        status_filter: status ?? null,
        total_matching: slice?.total_matching ?? null,
        items_total: slice?.rollup.total_items ?? null,
        refreshed: result.value.metadata.refreshed,
      });

      return reply.send(result.value);
    },
  );

  // The 200 reply is a CSV file, so it has no response schema; `Reply` types it instead.
  app.get<{ Querystring: z.output<typeof DashboardExportQuerySchema>; Reply: string }>(
    '/v1/dashboard/export',
    {
      config: { rbac: { capability: 'profiles.export' } },
      schema: {
        tags: ['dashboard'],
        summary: 'CSV export of dashboard items',
        description:
          'Returns a CSV (text/csv) of the dashboard items for the caller aggregator. Filters by optional status. Body is the CSV text, with Content-Disposition: attachment.',
        security: [{ bearerAuth: [] }],
        querystring: DashboardExportQuerySchema,
        response: { ...errorResponses(400, 401, 403, 500, 503) },
      },
    },
    async (req, reply) => {
      const auth = await requireApprovedAuth(req);
      const log = req.log.child({
        operation: 'dashboard.export',
        aggregator_id: auth.userId,
      });
      const start = Date.now();

      // Validated (and defaulted) by the route's `querystring` zod schema.
      const query = req.query;
      const { status, refresh } = query;
      const domain = await resolveRequestedDomain(auth, query.domain);

      const ss = getSignalStackWriter();
      if (!ss) {
        log.warn({ status: 'failure', sub: 'signalstack.disabled' });
        throw httpError('INTERNAL', {
          detail: 'Signalstack is not configured for this environment.',
        });
      }

      const actingOrgId = await resolveActingOrgId(auth, log);

      const result = await ss.exportDashboardCsv({
        actingOrgId,
        requestId: req.id,
        ...(status ? { status } : {}),
        domain,
        refresh,
      });

      if (!result.success) {
        log.error({
          status: 'failure',
          sub: 'signalstack.dashboard.export',
          error: result.error.message,
          code: result.error.code,
        });
        throw httpError('INTERNAL', {
          detail: `Signalstack dashboard export failed: ${result.error.code}`,
          cause: result.error,
        });
      }

      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        domain,
        status_filter: status ?? null,
        bytes: result.value.csv.length,
        filename: result.value.filename,
      });

      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header(
          'Content-Disposition',
          `attachment; filename="${result.value.filename.replaceAll('"', '')}"`,
        )
        .send(result.value.csv);
    },
  );

  // The 200 reply is a CSV file, so it has no response schema; `Reply` types it instead.
  app.post<{ Body: z.output<typeof ExportProfilesBodySchema>; Reply: string }>(
    '/v1/dashboard/export/profiles',
    {
      config: { rbac: { capability: 'profiles.view_pii' } },
      schema: {
        tags: ['dashboard'],
        summary: 'CSV export of DECRYPTED profile data for selected items',
        description:
          'Returns a CSV (text/csv) of decrypted profile data for the given item_ids, scoped to the caller aggregator. The signalstack admin key never leaves the server.',
        security: [{ bearerAuth: [] }],
        body: ExportProfilesBodySchema,
        response: { ...errorResponses(400, 401, 403, 500, 503) },
      },
    },
    async (req, reply) => {
      const auth = await requireApprovedAuth(req);
      const log = req.log.child({
        operation: 'dashboard.export.profiles',
        aggregator_id: auth.userId,
      });
      const start = Date.now();

      const { item_ids, domain: requestedDomain } = req.body;
      const domain = await resolveRequestedDomain(auth, requestedDomain);

      // The read runs with the coordinator's own token, so Signals checks its access.
      const ss = getRequestSignalStackWriter(req);
      if (!ss) {
        log.warn({ status: 'failure', sub: 'signalstack.disabled' });
        throw httpError('INTERNAL', {
          detail: 'Signalstack is not configured for this environment.',
        });
      }

      const actingOrgId = await resolveActingOrgId(auth, log);

      // Deduplicate so repeated ids do not count against EXPORT_MAX_ITEM_IDS.
      // Order is preserved, so CSV rows follow the request.
      const requestedIds = [...new Set(item_ids)];

      const result = await ss.fetchDecryptedProfiles({
        actingOrgId,
        itemIds: requestedIds,
        requestId: req.id,
      });
      if (!result.success) {
        log.error({
          status: 'failure',
          sub: 'signalstack.profiles.decrypt',
          error: result.error.message,
          code: result.error.code,
        });
        throw httpError('INTERNAL', {
          detail: `Signalstack profile decrypt failed: ${result.error.code}`,
          cause: result.error,
        });
      }

      const rows: SignalStackDecryptedProfileRow[] = result.value.profiles;
      const csv = buildDecryptedProfilesCsv(rows);
      const filename = `profiles-${domain}-${new Date().toISOString().slice(0, 10)}.csv`;

      // Signals decrypts only ids this org onboarded in its domains; the rest
      // come back in `skipped`. The UI only sends ids it listed, so a non-zero
      // count means a client bug or probing. Log counts only, never ids or item_state.
      const skippedCount = result.value.skipped.length;
      if (skippedCount > 0) {
        log.warn({
          status: 'success',
          sub: 'decrypt.unowned_ids_requested',
          domain,
          requested: requestedIds.length,
          returned: rows.length,
          skipped: skippedCount,
        });
      }

      // Do NOT log item_state values (PII). Counts only.
      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        domain,
        requested: requestedIds.length,
        returned: rows.length,
        skipped: skippedCount,
        bytes: csv.length,
      });

      // Withheld rows are dropped, not rejected, so the response does not reveal
      // ids that exist elsewhere. The count header makes the drop visible.
      return reply
        .header('Content-Type', 'text/csv; charset=utf-8')
        .header('X-Export-Skipped-Count', String(skippedCount))
        .header('Content-Disposition', `attachment; filename="${filename.replaceAll('"', '')}"`)
        .send(csv);
    },
  );
}

/**
 * Adds `verified_by_name` to each row's verification block, in one store read for the page.
 *
 * A failed read leaves the names out rather than failing the dashboard.
 */
async function addVerifierNames(
  items: Array<Record<string, unknown>>,
  log: FastifyRequest['log'],
): Promise<void> {
  const verified: Array<{
    item: Record<string, unknown>;
    block: z.output<typeof RowVerificationSchema>;
  }> = [];
  for (const item of items) {
    const parsed = RowVerificationSchema.safeParse(item.verification);
    if (parsed.success) verified.push({ item, block: parsed.data });
  }
  if (verified.length === 0) return;
  const names = await getUserStore().namesBySignalstackOrgId([
    ...new Set(verified.map(({ block }) => block.verified_by)),
  ]);
  if (!names.ok) {
    log.warn({
      status: 'failure',
      sub: 'userStore.namesBySignalstackOrgId',
      code: names.error.code,
    });
    return;
  }
  for (const { item, block } of verified) {
    item.verification = { ...block, verified_by_name: names.value[block.verified_by] ?? null };
  }
}

/**
 * Resolves the caller's signalstack organisation id.
 *
 * Uses the access-token claim, else the stored user row (covers a token issued
 * before approval).
 *
 * @param auth - The approved caller.
 * @param log - Request logger.
 * @returns The signalstack org id.
 * @throws DB_UNAVAILABLE if the store read fails.
 * @throws SIGNALSTACK_ORG_NOT_REGISTERED if neither source has a value.
 */
async function resolveActingOrgId(auth: AuthContext, log: FastifyRequest['log']): Promise<string> {
  let actingOrgId: string | null = auth.signalstackOrgId ?? null;
  if (!actingOrgId) {
    const row = await getUserStore().findById(auth.userId);
    if (!row.ok) {
      log.error({
        status: 'failure',
        sub: 'userStore.findById',
        code: row.error.code,
      });
      throw httpError('DB_UNAVAILABLE', {
        fields: { sub_operation: 'userStore.findById' },
      });
    }
    actingOrgId = row.value?.signalstackOrgId ?? null;
  }
  if (!actingOrgId) {
    log.warn({ status: 'failure', sub: 'signalstack.org_not_registered' });
    throw httpError('SIGNALSTACK_ORG_NOT_REGISTERED', {
      fields: { aggregator_id: auth.userId },
    });
  }
  return actingOrgId;
}

/**
 * Authenticates an approved coordinator and checks route access.
 *
 * A missing `user_id` claim is 403 FORBIDDEN; a coordinator not yet
 * approved is 403 NOT_APPROVED.
 */
async function requireApprovedAuth(req: FastifyRequest): Promise<AuthContext> {
  const result = await requireApproved(req);
  if (result.ok) {
    await recordRouteCaller(req, callerFromAuth(result.context));
    return result.context;
  }
  throwIfActingError(result.error);
  if (result.error.code === 'MISSING_USER_ID') {
    throw httpError('FORBIDDEN', {
      detail: result.error.message,
      fields: { reason: result.error.code },
    });
  }
  if (result.error.code === 'NOT_APPROVED') {
    throw httpError('NOT_APPROVED', {
      detail: result.error.message,
      fields: { reason: result.error.code },
    });
  }
  throw httpError('UNAUTHORIZED', {
    detail: result.error.message,
    fields: { reason: result.error.code },
  });
}
