/**
 * Registration links endpoints of the aggregator API (`@aggregator-dpg/api`).
 *
 *   POST /v1/links/create              create a link (QR is made client-side)
 *   GET  /v1/links                     list links scoped to aggregator
 *   GET  /v1/links/:id                 read a single link
 *   POST /v1/links/:id/activate        flip a draft link to live (idempotent)
 *   POST /v1/links/:id/deactivate      retire a link (idempotent)
 *
 * All endpoints need an authenticated aggregator JWT and are scoped by the
 * `user_id` claim.
 */

import { randomBytes } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { getUserStore } from '../services/user-store/index.js';
import { requireServedDomain } from './served-domains-shared.js';
import { getRegistrationLinksStore } from '../services/registration-links-store/index.js';
import type {
  RegistrationLink,
  RegistrationLinkStatus,
} from '../services/registration-links-store/index.js';
import type { AuthContext } from '../services/auth/access-token.js';
import { httpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { keysetPage, pageStart } from './keyset-cursor.js';
import { config, enabledRegistrationModes } from '../config.js';
import { getDb } from '../db/client.js';
import { onboarding } from '../db/schema.js';
import { getNetworkConfig } from '../services/network-config.js';
import { stripTrailingSlashes } from '@aggregator-dpg/shared-primitives/url';
import {
  botsForDomain,
  modeOffersVoice,
  resolveDefaultVoiceBot,
  resolveVoiceBot,
} from '../services/voice-bots/index.js';
import type { ResolvedNetworkConfig, VoiceBot } from '@aggregator-dpg/network-config/interface';
import { requireCoordinatorAuth } from './coordinator-auth-shared.js';

type LinkMetrics = {
  total: number;
  passed: number;
  failed: number;
  skipped: number;
};

const ZERO_METRICS: LinkMetrics = { total: 0, passed: 0, failed: 0, skipped: 0 };

/**
 * Sums the `onboarding` rows (source='link') for the given link ids of one
 * aggregator. Returns a Map keyed by link_id; a missing key means no submissions yet.
 */
async function fetchLinkMetrics(
  userId: string,
  linkIds: string[],
): Promise<Map<string, LinkMetrics>> {
  const out = new Map<string, LinkMetrics>();
  if (linkIds.length === 0) return out;
  const rows = await getDb()
    .select({
      linkId: onboarding.linkId,
      total: sql<number>`coalesce(sum(${onboarding.total}), 0)::int`,
      passed: sql<number>`coalesce(sum(${onboarding.passed}), 0)::int`,
      failed: sql<number>`coalesce(sum(${onboarding.failed}), 0)::int`,
      skipped: sql<number>`coalesce(sum(${onboarding.skipped}), 0)::int`,
    })
    .from(onboarding)
    .where(
      and(
        eq(onboarding.userId, userId),
        eq(onboarding.source, 'link'),
        inArray(onboarding.linkId, linkIds),
      ),
    )
    .groupBy(onboarding.linkId);
  for (const r of rows) {
    if (!r.linkId) continue;
    out.set(r.linkId, {
      total: r.total ?? 0,
      passed: r.passed ?? 0,
      failed: r.failed ?? 0,
      skipped: r.skipped ?? 0,
    });
  }
  return out;
}

const CreateLinkBodySchema = z.object({
  domain: z.string().min(1),
  /**
   * Optional slug: lowercase, hyphen-separated, 3-60 chars. On collision a short
   * random suffix is added; `public_url` carries the final slug.
   */
  slug: z
    .string()
    .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase + hyphens (a-z, 0-9)')
    .min(3)
    .max(60)
    .optional(),
  context: z.record(z.string(), z.unknown()).default({}),
  status: z.enum(['draft', 'live']).default('draft'),
  /**
   * Registration mode key (e.g. `voice`, `form`), checked against the network
   * config's `registration_modes`. Defaults to `form`. Cannot be changed after creation.
   */
  registration_mode: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
  /**
   * Voice bot callers dial for this link. Only for modes that offer voice; omit it
   * to take the domain's default (or only) bot, which is stored on the link.
   * Cannot be changed after creation.
   */
  voice_bot_key: z
    .string()
    .regex(/^[a-z][a-z0-9_]*$/)
    .optional(),
  expires_at: z.iso
    .datetime({ offset: true })
    .nullish()
    .transform((v) => (v ? new Date(v) : null)),
});

/**
 * Patch shape for `PATCH /v1/links/:id`. Only draft-editable fields; `domain`
 * and `status` are not editable here.
 */
const UpdateLinkBodySchema = z
  .object({
    slug: z
      .string()
      .regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/, 'slug must be lowercase + hyphens (a-z, 0-9)')
      .min(3)
      .max(60)
      .optional(),
    context: z.record(z.string(), z.unknown()).optional(),
    expires_at: z.iso
      .datetime({ offset: true })
      .nullish()
      .transform((v) => (v === undefined ? undefined : v === null ? null : new Date(v))),
  })
  .strict();

const SLUG_RETRIES = 5;

/** Query for the links list. Pages follow `next_cursor`; `offset` is kept for older clients. */
const ListQuerySchema = z.object({
  status: z.enum(['draft', 'live', 'retired']).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
  cursor: z
    .string()
    .min(1)
    .optional()
    .describe('Opaque cursor from `next_cursor` of the previous page.'),
  offset: z.coerce
    .number()
    .int()
    .min(0)
    .optional()
    .meta({ deprecated: true })
    .describe('Deprecated: use `cursor`. Rows to skip (default 0); not allowed with `cursor`.'),
});

/** Path params for routes addressing a single registration link. */
const LinkParamsSchema = z.object({
  id: z.string().min(1).describe('Registration link id (UUID).'),
});

/** Query for `GET /v1/links/voice-bots`. */
const VoiceBotsQuerySchema = z.object({
  domain: z.string().min(1).describe('Network domain id the link is for.'),
});

/** Wire shape of a voice bot: the config entry without `domains`. */
const VoiceBotResponseSchema = z.object({
  key: z.string(),
  display_name: z.string(),
  phone: z.string(),
  languages: z.array(z.string()),
  description: z.string().optional(),
});

/** 200 payload for the coordinator's voice-bot picker. */
const VoiceBotsResponseSchema = z.object({
  voice_bots: z.array(VoiceBotResponseSchema),
  default_voice_bot_key: z.string().nullable(),
});

/** Canonical wire shape of a registration link (see {@link buildResponse}). */
const LinkResponseSchema = z
  .object({
    link_id: z.string(),
    slug: z.string(),
    domain: z.string(),
    status: z.string(),
    registration_mode: z.string(),
    voice_bot_key: z.string().nullable(),
    voice_bot: VoiceBotResponseSchema.nullable(),
    context: z.record(z.string(), z.unknown()),
    expires_at: z.string().nullable(),
    public_url: z.string().nullable(),
    qr_url: z.string().nullable(),
    qr_expires_at: z.string().nullable(),
    metrics: z
      .object({
        total: z.number(),
        passed: z.number(),
        failed: z.number(),
        skipped: z.number(),
      })
      .loose(),
    created_at: z.string(),
    updated_at: z.string(),
  })
  .loose();

/** 200 payload for the paginated links list. */
const ListLinksResponseSchema = z
  .object({
    items: z.array(LinkResponseSchema),
    total: z.number(),
    limit: z.number(),
    offset: z.number(),
    next_cursor: z
      .string()
      .optional()
      .describe('Cursor for the next page; absent on the last page.'),
  })
  .loose();

export function registerRegistrationLinksRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  app.post(
    '/v1/links/create',
    {
      config: { rbac: { capability: 'profiles.onboard' } },
      schema: {
        tags: ['registration-links'],
        summary: 'Create a shareable registration link',
        description:
          'Creates a shareable registration link for the caller aggregator, scoped to a domain (seeker/provider). `domain` and `registration_mode` are validated against the active network config at request time. Drafts are metadata-only; status=live also mints the public URL. The QR is generated client-side from that URL (#650).',
        security: [{ bearerAuth: [] }],
        body: CreateLinkBodySchema,
        response: {
          201: LinkResponseSchema,
          ...errorResponses(400, 401, 403, 500, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const log = req.log.child({
        operation: 'registrationLinks.create',
        actor: auth.subject,
        aggregator_id: auth.userId,
      });
      const start = Date.now();

      // Validated by the route schema; `expires_at` is a Date or null.
      const body = req.body;
      const networkCfg = await getNetworkConfig();
      if (!networkCfg.domainIds.includes(body.domain)) {
        throw httpError('SCHEMA_VALIDATION', {
          detail: `unknown domain '${body.domain}' — valid: ${networkCfg.domainIds.join(', ')}`,
          fields: { domain: 'invalid' },
        });
      }
      await requireServedDomain(auth, body.domain);

      const declaredModes = Object.keys(networkCfg.aggregator.registration_modes ?? {});
      // Enforce AGGREGATOR_ONBOARDING_ENABLED here; hiding a mode in the UI is not
      // enough. When unset, every declared mode is enabled.
      const enabledModes = enabledRegistrationModes(declaredModes);
      // No mode given: use `form` if enabled, else the first enabled mode. That can
      // be `voice` (account-only) when `form` is withheld. The response returns the mode used.
      const modeKey =
        body.registration_mode ??
        (enabledModes.includes('form') ? 'form' : enabledModes[0]) ??
        'form';
      if (!enabledModes.includes(modeKey)) {
        throw httpError('INVALID_REGISTRATION_MODE', {
          detail: declaredModes.includes(modeKey)
            ? `registration_mode '${modeKey}' is not enabled for this deployment`
            : `registration_mode '${modeKey}' is not declared for this network`,
          fields: { declared: declaredModes, enabled: enabledModes },
        });
      }
      const voiceBotKey = checkVoiceBotChoice(body.voice_bot_key, modeKey, body.domain, networkCfg);
      const store = getRegistrationLinksStore();

      // Try the caller's slug first and add a short random suffix on collision.
      // Without one, use a random stem.
      let created;
      let slug = '';
      for (let attempt = 0; attempt < SLUG_RETRIES; attempt++) {
        if (body.slug) {
          slug = attempt === 0 ? body.slug : `${body.slug}-${randomSuffix()}`;
        } else {
          slug = generateSlug();
        }
        const result = await store.create({
          userId: auth.userId,
          slug,
          domain: body.domain,
          context: body.context,
          status: body.status,
          registrationMode: modeKey,
          voiceBotKey,
          expiresAt: body.expires_at,
          createdBy: auth.subject,
        });
        if (result.ok) {
          created = result.value;
          break;
        }
        if (result.error.code !== 'SLUG_COLLISION') {
          log.error({
            status: 'failure',
            sub: 'store.create',
            error: result.error.code,
            latency_ms: Date.now() - start,
          });
          throw httpError('DB_UNAVAILABLE', { cause: new Error(result.error.message) });
        }
        log.warn({ status: 'retry', reason: 'slug_collision', attempt, slug });
      }
      if (!created) {
        log.error({
          status: 'failure',
          reason: 'slug_retries_exhausted',
          latency_ms: Date.now() - start,
        });
        throw httpError('DUPLICATE_SLUG', {
          detail: 'Could not allocate a unique slug for the link. Please retry.',
        });
      }

      // Coordinator org_slug for the URL path.
      const userStore = getUserStore();
      const aggLookup = await userStore.findById(auth.userId);
      if (!aggLookup.ok || !aggLookup.value) {
        throw httpError('DB_UNAVAILABLE', {
          cause: new Error(
            aggLookup.ok ? 'aggregator row missing for caller' : aggLookup.error.message,
          ),
        });
      }
      const callerOrgSlug = aggLookup.value.orgSlug;

      // The public URL exists only once the link is live; a draft slug can still
      // change. The QR is generated client-side from the URL.
      if (created.status === 'draft') {
        log.info({
          status: 'success',
          latency_ms: Date.now() - start,
          link_id: created.id,
          slug: created.slug,
          domain: created.domain,
          link_status: 'draft',
        });
        return reply.code(201).send(await buildResponse(created, callerOrgSlug));
      }

      // status === 'live': activate at create.
      const publicUrl = buildPublicUrl(callerOrgSlug, slug);

      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        link_id: created.id,
        slug: created.slug,
        domain: created.domain,
      });

      return reply.code(201).send(await buildResponse(created, callerOrgSlug, { publicUrl }));
    },
  );

  app.get(
    '/v1/links/voice-bots',
    {
      config: { rbac: { capability: 'profiles.onboard' } },
      schema: {
        tags: ['registration-links'],
        summary: 'List the voice bots a link in a domain can use',
        description:
          'Voice bots configured for the domain, plus the key of the domain default (null when several bots serve it and none is the default). Feeds the bot picker on the link form.',
        security: [{ bearerAuth: [] }],
        querystring: VoiceBotsQuerySchema,
        response: {
          200: VoiceBotsResponseSchema,
          ...errorResponses(400, 401, 403, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const log = req.log.child({
        operation: 'registrationLinks.voiceBots',
        actor: auth.subject,
        aggregator_id: auth.userId,
      });
      const { domain } = req.query;
      const networkCfg = await getNetworkConfig();
      if (!networkCfg.domainIds.includes(domain)) {
        throw httpError('SCHEMA_VALIDATION', {
          detail: `unknown domain '${domain}' — valid: ${networkCfg.domainIds.join(', ')}`,
          fields: { domain: 'invalid' },
        });
      }
      await requireServedDomain(auth, domain);

      const bots = botsForDomain(domain, networkCfg);
      log.info({ status: 'success', domain, returned: bots.length });
      return reply.send({
        voice_bots: bots.map(toVoiceBotResponse),
        default_voice_bot_key: resolveDefaultVoiceBot(domain, networkCfg)?.key ?? null,
      });
    },
  );

  app.get(
    '/v1/links',
    {
      config: { rbac: { capability: 'profiles.view' } },
      schema: {
        tags: ['registration-links'],
        summary: "List the caller aggregator's registration links",
        description: 'Paginated list (newest first) of registration links with status + counters.',
        security: [{ bearerAuth: [] }],
        querystring: ListQuerySchema,
        response: {
          200: ListLinksResponseSchema,
          ...errorResponses(400, 401, 403, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      const log = req.log.child({
        operation: 'registrationLinks.list',
        actor: auth.subject,
        aggregator_id: auth.userId,
      });
      const start = Date.now();

      // Validated and defaulted by the route schema.
      const { status, limit, cursor } = req.query;
      const offset = req.query.offset ?? 0;
      const after = pageStart(cursor, req.query.offset);

      const orgSlug = await resolveOrgSlug(auth.userId);
      // One extra row tells whether another page follows.
      const result = await getRegistrationLinksStore().list(auth.userId, {
        ...(status ? { status } : {}),
        limit: limit + 1,
        offset,
        after,
      });
      if (!result.ok) {
        throw httpError('DB_UNAVAILABLE', { cause: new Error(result.error.message) });
      }
      const page = keysetPage(result.value.rows, limit);

      // One grouped query for all link metrics, avoiding N+1.
      const metricsById = await fetchLinkMetrics(
        auth.userId,
        page.rows.map((r) => r.id),
      );
      const items = await Promise.all(
        page.rows.map((row) =>
          buildResponse(row, orgSlug, { metrics: metricsById.get(row.id) ?? ZERO_METRICS }),
        ),
      );

      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        total: result.value.total,
        returned: items.length,
      });

      return reply.send({
        items,
        total: result.value.total,
        limit,
        offset,
        ...(page.nextCursor ? { next_cursor: page.nextCursor } : {}),
      });
    },
  );

  app.patch(
    '/v1/links/:id',
    {
      config: { rbac: { capability: 'profiles.onboard' } },
      schema: {
        tags: ['registration-links'],
        summary: 'Update a registration link',
        description:
          'Partial update of mutable draft-link fields (slug, context, expiry). Only draft links can be edited; `registration_mode` and `domain` are immutable and unknown keys are rejected with 400.',
        security: [{ bearerAuth: [] }],
        params: LinkParamsSchema,
        body: UpdateLinkBodySchema,
        response: {
          200: LinkResponseSchema,
          ...errorResponses(400, 401, 403, 409, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      // Validated by the route schemas; the `.strict()` schema rejects unknown keys
      // such as registration_mode.
      const { id: linkId } = req.params;
      const log = req.log.child({
        operation: 'registrationLinks.update',
        actor: auth.subject,
        link_id: linkId,
      });
      const start = Date.now();

      const body = req.body;

      const store = getRegistrationLinksStore();
      const link = await findOwnLink(linkId, auth.userId);
      if (link.status !== 'draft') {
        throw httpError('CONFLICT', {
          detail: 'Only draft links can be edited. Retire this link and create a new one.',
          fields: { link_status: link.status },
        });
      }

      // Same slug retry as create. Without a requested slug, keep the current one.
      let updated;
      if (body.slug !== undefined) {
        for (let attempt = 0; attempt < SLUG_RETRIES; attempt += 1) {
          const slug = attempt === 0 ? body.slug : `${body.slug}-${randomSuffix()}`;
          const result = await store.updateDraft(linkId, auth.userId, {
            slug,
            ...(body.context !== undefined ? { context: body.context } : {}),
            ...(body.expires_at !== undefined ? { expiresAt: body.expires_at } : {}),
          });
          if (result.ok) {
            updated = result.value;
            break;
          }
          if (result.error.code !== 'SLUG_COLLISION') {
            if (result.error.code === 'NOT_FOUND') {
              throw httpError('CONFLICT', {
                detail: 'Link is no longer a draft — edit blocked.',
              });
            }
            log.error({
              status: 'failure',
              sub: 'store.updateDraft',
              error: result.error.code,
              latency_ms: Date.now() - start,
            });
            throw httpError('DB_UNAVAILABLE', { cause: new Error(result.error.message) });
          }
          log.warn({ status: 'retry', reason: 'slug_collision', attempt, slug });
        }
        if (!updated) {
          log.error({
            status: 'failure',
            reason: 'slug_retries_exhausted',
            latency_ms: Date.now() - start,
          });
          throw httpError('DUPLICATE_SLUG', {
            detail: 'Could not allocate a unique slug for the link. Please retry.',
          });
        }
      } else {
        const result = await store.updateDraft(linkId, auth.userId, {
          ...(body.context !== undefined ? { context: body.context } : {}),
          ...(body.expires_at !== undefined ? { expiresAt: body.expires_at } : {}),
        });
        if (!result.ok) {
          if (result.error.code === 'NOT_FOUND') {
            throw httpError('CONFLICT', {
              detail: 'Link is no longer a draft — edit blocked.',
            });
          }
          throw httpError('DB_UNAVAILABLE', { cause: new Error(result.error.message) });
        }
        updated = result.value;
      }

      const orgSlug = await resolveOrgSlug(auth.userId);
      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        slug: updated.slug,
        slug_changed: body.slug !== undefined,
      });
      return reply.send(await buildResponse(updated, orgSlug));
    },
  );

  app.get(
    '/v1/links/:id',
    {
      config: { rbac: { capability: 'profiles.view' } },
      schema: {
        tags: ['registration-links'],
        summary: 'Read a registration link',
        description: 'Full link row including counters + status.',
        security: [{ bearerAuth: [] }],
        params: LinkParamsSchema,
        response: {
          200: LinkResponseSchema,
          ...errorResponses(400, 401, 403, 503),
        },
      },
    },
    async (req, reply) => {
      const auth = await requireCoordinatorAuth(req);
      // Validated by the route schema.
      const { id: linkId } = req.params;

      const link = await findOwnLink(linkId, auth.userId);
      const orgSlug = await resolveOrgSlug(auth.userId);
      return reply.send(await buildResponse(link, orgSlug));
    },
  );

  app.post(
    '/v1/links/:id/activate',
    {
      config: { rbac: { capability: 'profiles.onboard' } },
      schema: {
        tags: ['registration-links'],
        summary: 'Activate a registration link',
        description:
          'Flips the link status to live so the public form accepts submissions and returns the public URL. Idempotent when already live; retired links cannot be reactivated (409).',
        security: [{ bearerAuth: [] }],
        params: LinkParamsSchema,
        response: {
          200: LinkResponseSchema,
          ...errorResponses(400, 401, 403, 409, 500, 503),
        },
      },
    },
    async (req, reply) => {
      // Validated by the route schema.
      const change = await beginLinkStatusChange(req, req.params.id, 'registrationLinks.activate');
      const { link, orgSlug } = change;
      if (link.status === 'live') {
        change.log.info({
          status: 'skipped',
          reason: 'already_live',
          latency_ms: Date.now() - change.start,
        });
        return reply.send(await buildResponse(link, orgSlug));
      }
      if (link.status === 'retired') {
        throw httpError('CONFLICT', { detail: 'Retired links cannot be reactivated.' });
      }

      // The slug is now fixed, so the public URL is final. The QR is generated client-side.
      const publicUrl = buildPublicUrl(orgSlug, link.slug);

      const updated = await commitLinkStatus(change, 'live');
      return reply.send(await buildResponse(updated, orgSlug, { publicUrl }));
    },
  );

  app.post(
    '/v1/links/:id/deactivate',
    {
      config: { rbac: { capability: 'profiles.onboard' } },
      schema: {
        tags: ['registration-links'],
        summary: 'Deactivate a registration link',
        description:
          'Flips status to retired — the public form returns 410 for further submissions. Idempotent when already retired.',
        security: [{ bearerAuth: [] }],
        params: LinkParamsSchema,
        response: {
          200: LinkResponseSchema,
          ...errorResponses(400, 401, 403, 503),
        },
      },
    },
    async (req, reply) => {
      // Validated by the route schema.
      const change = await beginLinkStatusChange(
        req,
        req.params.id,
        'registrationLinks.deactivate',
      );
      const { link, orgSlug } = change;
      if (link.status === 'retired') {
        change.log.info({
          status: 'skipped',
          reason: 'already_retired',
          latency_ms: Date.now() - change.start,
        });
        return reply.send(await buildResponse(link, orgSlug));
      }

      const updated = await commitLinkStatus(change, 'retired');
      return reply.send(await buildResponse(updated, orgSlug));
    },
  );
}

/** A status change on one of the caller's own links, started by {@link beginLinkStatusChange}. */
interface LinkStatusChange {
  auth: AuthContext;
  linkId: string;
  log: FastifyBaseLogger;
  /** When the request started, for `latency_ms`. */
  start: number;
  link: RegistrationLink;
  orgSlug: string;
}

/**
 * Starts a status change: verifies the coordinator, then reads its link and its org slug.
 *
 * @param req - The incoming request.
 * @param linkId - The link id from the path.
 * @param operation - The log operation name.
 * @returns The verified caller, the link and the request logger.
 * @throws The sign-in and link-read errors of {@link requireCoordinatorAuth} and {@link findOwnLink}.
 */
async function beginLinkStatusChange(
  req: FastifyRequest,
  linkId: string,
  operation: string,
): Promise<LinkStatusChange> {
  const auth = await requireCoordinatorAuth(req);
  const log = req.log.child({ operation, actor: auth.subject, link_id: linkId });
  const start = Date.now();
  const link = await findOwnLink(linkId, auth.userId);
  const orgSlug = await resolveOrgSlug(auth.userId);
  return { auth, linkId, log, start, link, orgSlug };
}

/**
 * Writes the link's new status and logs the change.
 *
 * @param change - The started change.
 * @param nextStatus - The status to set.
 * @returns The updated link.
 * @throws DB_UNAVAILABLE if the store write fails.
 */
async function commitLinkStatus(
  change: LinkStatusChange,
  nextStatus: RegistrationLinkStatus,
): Promise<RegistrationLink> {
  const updated = await getRegistrationLinksStore().updateStatus(
    change.linkId,
    change.auth.userId,
    nextStatus,
  );
  if (!updated.ok) {
    throw httpError('DB_UNAVAILABLE', { cause: new Error(updated.error.message) });
  }
  change.log.info({
    status: 'success',
    latency_ms: Date.now() - change.start,
    previous_status: change.link.status,
  });
  return updated.value;
}

/**
 * Reads one of the caller's own registration links.
 *
 * @param linkId - The link id from the path.
 * @param userId - The caller's `users.id`; the store returns only that user's links.
 * @returns The link.
 * @throws DB_UNAVAILABLE if the store read fails.
 * @throws FORBIDDEN if no link of the caller has this id, so other coordinators' links cannot be enumerated.
 */
async function findOwnLink(linkId: string, userId: string): Promise<RegistrationLink> {
  const found = await getRegistrationLinksStore().findById(linkId, userId);
  if (!found.ok) {
    throw httpError('DB_UNAVAILABLE', { cause: new Error(found.error.message) });
  }
  if (!found.value) {
    throw httpError('FORBIDDEN', { detail: 'Link not accessible.' });
  }
  return found.value;
}

/**
 * Resolves the caller's org_slug, used as a path segment in the public URL.
 */
async function resolveOrgSlug(userId: string): Promise<string> {
  const result = await getUserStore().findById(userId);
  if (!result.ok || !result.value) {
    throw httpError('DB_UNAVAILABLE', {
      cause: new Error(result.ok ? 'aggregator row missing for caller' : result.error.message),
    });
  }
  return result.value.orgSlug;
}

interface ResponseOverrides {
  publicUrl?: string;
  metrics?: LinkMetrics;
}

/**
 * Renders a registration link as the API response shape. The public URL is
 * built per request from `org_slug`.
 *
 * `qr_url` / `qr_expires_at` are always `null`; the QR is generated
 * client-side from `public_url`. They will be removed later.
 *
 * @param orgSlug - The owning aggregator's `org_slug`, used in the public URL.
 */
async function buildResponse(
  row: RegistrationLink,
  orgSlug: string,
  overrides: ResponseOverrides = {},
): Promise<z.input<typeof LinkResponseSchema>> {
  // Drafts and retired links have no public URL.
  const isPublished = row.status === 'live';
  const publicUrl = isPublished ? (overrides.publicUrl ?? buildPublicUrl(orgSlug, row.slug)) : null;
  // No server-side QR URL.
  const qrUrl: string | null = null;
  const qrExpiresAt: string | null = null;
  // List calls pass `metrics` from one grouped query; single reads look them up.
  const metrics =
    overrides.metrics ?? (await fetchLinkMetrics(row.userId, [row.id])).get(row.id) ?? ZERO_METRICS;
  // Only modes that offer voice carry a bot; old `form`/`voice` links never show one.
  const cfg = await getNetworkConfig();
  const bot = modeOffersVoice(row.registrationMode, cfg) ? resolveVoiceBot(row, cfg).bot : null;
  return {
    link_id: row.id,
    slug: row.slug,
    domain: row.domain,
    status: row.status,
    registration_mode: row.registrationMode,
    voice_bot_key: row.voiceBotKey,
    voice_bot: bot ? toVoiceBotResponse(bot) : null,
    context: row.context,
    expires_at: row.expiresAt ? row.expiresAt.toISOString() : null,
    public_url: publicUrl,
    qr_url: qrUrl,
    qr_expires_at: qrExpiresAt,
    metrics,
    created_at: row.createdAt.toISOString(),
    updated_at: row.updatedAt.toISOString(),
  };
}

/**
 * Drops `domains` from a configured bot for the wire.
 */
function toVoiceBotResponse(bot: VoiceBot): z.infer<typeof VoiceBotResponseSchema> {
  return {
    key: bot.key,
    display_name: bot.display_name,
    phone: bot.phone,
    languages: bot.languages,
    ...(bot.description !== undefined ? { description: bot.description } : {}),
  };
}

/**
 * Validates the coordinator's voice-bot choice against the mode and domain.
 *
 * @param requested - `voice_bot_key` from the create body, if any.
 * @param modeKey - The resolved registration mode.
 * @param domain - The link's domain.
 * @param cfg - The resolved network config.
 * @returns The key to store: the chosen one, else the domain's default or only bot,
 *   or `null` only when no bot serves the domain.
 * @throws SCHEMA_VALIDATION when the mode does not offer voice and a key was sent.
 * @throws INVALID_VOICE_BOT when the key is unknown or serves another domain.
 * @throws VOICE_BOT_REQUIRED when several bots serve the domain and none is the default.
 */
function checkVoiceBotChoice(
  requested: string | undefined,
  modeKey: string,
  domain: string,
  cfg: ResolvedNetworkConfig,
): string | null {
  if (!modeOffersVoice(modeKey, cfg)) {
    if (requested !== undefined) {
      throw httpError('SCHEMA_VALIDATION', {
        detail: `voice_bot_key is not allowed for registration_mode '${modeKey}'`,
        fields: { voice_bot_key: 'not allowed for this mode' },
      });
    }
    return null;
  }
  const serving = botsForDomain(domain, cfg);
  if (requested !== undefined) {
    if (!serving.some((b) => b.key === requested)) {
      throw httpError('INVALID_VOICE_BOT', {
        detail: `voice_bot_key '${requested}' does not serve domain '${domain}'`,
        fields: { configured: serving.map((b) => b.key) },
      });
    }
    return requested;
  }
  // Store the bot the link resolves to now, not `null`: a later second bot or a
  // changed default must not move or drop the voice option on a live link.
  const resolved = resolveDefaultVoiceBot(domain, cfg);
  if (serving.length > 1 && resolved === null) {
    throw httpError('VOICE_BOT_REQUIRED', {
      fields: { configured: serving.map((b) => b.key) },
    });
  }
  return resolved?.key ?? null;
}

/**
 * Generates the short hex suffix added to a slug on a collision.
 */
function randomSuffix(bytes = 2): string {
  return randomBytes(bytes).toString('hex');
}

/**
 * Generates a random URL-safe slug (16 hex chars). The route still retries on
 * a unique-violation.
 */
function generateSlug(): string {
  return randomBytes(8).toString('hex');
}

/**
 * Builds the public URL for a link: `${base}/<org_slug>/<slug>`.
 */
function buildPublicUrl(orgSlug: string, slug: string): string {
  const base = stripTrailingSlashes(config.PUBLIC_LINK_BASE_URL);
  return `${base}/${orgSlug}/${slug}`;
}
