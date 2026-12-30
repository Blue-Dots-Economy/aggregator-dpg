/**
 * Public identity-probe endpoint for the registration form, in the aggregator
 * API (`@aggregator-dpg/api`).
 *
 *   GET /public/v1/aggregators/:orgSlug/lookup?email&phone_number&network&domain
 *
 * Anonymous. The probe runs under the `orgSlug` coordinator's signalstack org
 * and creates no item. The BFF uses the result to open a fresh form or resume
 * a profile.
 */

import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { getUserStore } from '../services/user-store/index.js';
import { getSignalStackWriter } from '../services/signalstack.js';
import { parseKnownPhone } from '../services/phone.js';
import { httpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { consume } from '../services/rate-limiter/index.js';
import { config } from '../config.js';
import { errorType } from '@aggregator-dpg/shared-primitives/errors';

const ParamsSchema = z.object({
  orgSlug: z.string().min(1).describe('Aggregator organisation slug.'),
});

const QuerySchema = z
  .object({
    email: z.string().trim().check(z.email()).optional(),
    phone_number: z.string().trim().min(1).optional(),
    network: z.string().trim().min(1),
    domain: z.string().trim().min(1),
  })
  .refine((v) => Boolean(v.email) || Boolean(v.phone_number), {
    message: 'Either email or phone_number is required.',
  });

/** Wire shape of the signalstack identity probe forwarded verbatim to the BFF. */
const LookupResponseSchema = z
  .object({
    user_exists: z.boolean(),
    owned_elsewhere: z
      .boolean()
      .meta({ deprecated: true })
      .describe('Always false. Each aggregator creates its own profile for a person.'),
    lifecycle_summary: z
      .object({
        primary_item: z
          .object({
            item_id: z.string(),
            lifecycle_status: z.enum(['draft', 'live', 'paused']),
          })
          .loose(),
      })
      .loose()
      .nullable(),
  })
  .loose();

/**
 * Registers the public lookup route.
 *
 * Returns 200 with the probe payload, 400 when no identity is given, 404 for an
 * unknown slug or one with no signalstack org, 429 on rate limit, and 502 when
 * signalstack fails.
 *
 * @param app - Fastify instance.
 */
export function registerPublicLookupRoute(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  app.get(
    '/public/v1/aggregators/:orgSlug/lookup',
    {
      config: { rbac: { access: 'public' } },
      schema: {
        tags: ['public-registration'],
        summary: 'Probe an identity before opening the registration form',
        description:
          'Anonymous identity probe used by the public registration form. Classifies the supplied email/phone as new (user_exists=false) or an existing person, with the lifecycle of the profile they hold with this aggregator, if any. Requires at least one of email or phone_number, plus the network and domain to scope the signalstack probe.',
        params: ParamsSchema,
        querystring: QuerySchema,
        response: {
          200: LookupResponseSchema,
          ...errorResponses(400, 404, 429, 502, 503),
        },
      },
    },
    async (req, reply) => {
      const { orgSlug } = req.params;
      const log = req.log.child({ operation: 'public.lookup', org_slug: orgSlug });
      const start = Date.now();

      // Same limit as link submit; a fallback if the BFF Turnstile check is off.
      const ip = (req.ip ?? '0.0.0.0').toString();
      const rate = await consume({
        namespace: 'public-lookup',
        key: `${orgSlug}:${ip}`,
        windowSeconds: config.PUBLIC_SUBMIT_RATE_WINDOW_SECONDS,
        max: config.PUBLIC_SUBMIT_RATE_MAX_PER_WINDOW,
      });
      if (!rate.allowed) {
        void reply.header('Retry-After', String(rate.retryAfterSeconds));
        log.warn({ status: 'rate_limited', count: rate.count, ip });
        throw httpError('RATE_LIMITED', {
          detail: `Retry in ${rate.retryAfterSeconds}s.`,
        });
      }

      // Validated by the route's `querystring` schema, including email-or-phone.
      const q = req.query;

      // An unknown slug and a coordinator without an organisation both answer 404.
      const aggLookup = await getUserStore().findBySlug(orgSlug);
      if (!aggLookup.ok) {
        throw httpError('DB_UNAVAILABLE', {
          fields: { sub_operation: 'userStore.findBySlug' },
        });
      }
      if (!aggLookup.value?.parentOrgId) {
        log.warn({ status: 'failure', sub: 'aggregator.not_found' });
        throw httpError('NOT_FOUND', { detail: 'Unknown aggregator.' });
      }
      const caller = {
        actingOrgId: aggLookup.value.parentOrgId,
        coordinatorId: aggLookup.value.id,
      };

      // Normalise to E.164, the form onboarding writes. Any valid number finds a stored person.
      let phoneNumber: string | undefined;
      if (q.phone_number) {
        const normalised = parseKnownPhone(q.phone_number);
        if (!normalised.ok) {
          throw httpError('INVALID_PHONE', { detail: normalised.error.message });
        }
        phoneNumber = normalised.value;
      }

      const ss = getSignalStackWriter();
      if (!ss) {
        // Signalstack not configured: 503, distinct from a 404 unknown slug.
        log.error({ status: 'failure', sub: 'signalstack.disabled' });
        throw httpError('SIGNALSTACK_ORG_NOT_REGISTERED', {
          detail: 'Signalstack integration is not configured.',
        });
      }

      const probe = await ss.probeUser({
        ...caller,
        requestId: req.id,
        ...(q.email ? { email: q.email } : {}),
        ...(phoneNumber ? { phoneNumber } : {}),
        network: q.network,
        domain: q.domain,
      });

      if (!probe.success) {
        log.error({
          status: 'failure',
          sub: 'signalstack.probe',
          latency_ms: Date.now() - start,
          error: probe.error.message,
          error_type: errorType(probe.error),
        });
        throw httpError('SIGNALSTACK_PROBE_FAILED', {
          detail: probe.error.message,
          fields: { code: probe.error.code },
          cause: probe.error,
        });
      }

      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        user_exists: probe.value.user_exists,
        has_lifecycle: probe.value.lifecycle_summary !== null,
      });
      return reply.send({ ...probe.value, owned_elsewhere: false });
    },
  );
}
