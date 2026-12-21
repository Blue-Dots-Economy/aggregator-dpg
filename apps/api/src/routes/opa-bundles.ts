/**
 * `GET /v1/opa/bundles/signals.tar.gz`: the OPA bundle Signals' OPA sidecar
 * polls (`@aggregator-dpg/api`).
 *
 * The bundle holds the access policy, the role catalogue and the org tree
 * (`services/signals-bundle`). Only a Keycloak client-credentials token from a
 * client in `SIGNALS_BUNDLE_ALLOWED_AZP` may fetch it. The response carries an
 * `ETag`; a matching `If-None-Match` answers `304` with no body.
 *
 * @module apps/api/routes/opa-bundles
 */
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { z } from 'zod';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { config } from '../config.js';
import { httpError, type HttpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { logger } from '../logger.js';
import { authenticateAny } from '../services/auth/access-token.js';
import { isServiceAccount } from '../services/authz/route-access.js';
import { getSignalsBundle } from '../services/signals-bundle/index.js';

/** The one bundle served; the path keeps a parameter so the template stays kebab-case. */
const SIGNALS_BUNDLE_FILE = 'signals.tar.gz';

/** OPA revalidates on every poll; the `ETag` makes an unchanged poll cheap. */
const CACHE_CONTROL = 'no-cache';

/**
 * Whether an `If-None-Match` header matches `etag` (a list or `*`).
 *
 * @param header - The raw `If-None-Match` value.
 * @param etag - The current strong ETag, quoted.
 * @returns True when the client already holds this bundle.
 */
function matchesEtag(header: string | undefined, etag: string): boolean {
  if (!header) return false;
  return header
    .split(',')
    .map((t) => t.trim().replace(/^W\//, ''))
    .some((t) => t === '*' || t === etag);
}

/** Admits only a service-account token from an allowed client; logs every refusal. */
async function requireSignalsClient(req: FastifyRequest): Promise<HttpError | null> {
  const result = await authenticateAny(req, { allowedAzp: config.SIGNALS_BUNDLE_ALLOWED_AZP });
  if (!result.ok) {
    const isAzp = result.error.code === 'AZP_NOT_ALLOWED';
    logger.warn(
      {
        operation: 'signalsBundle.serve',
        status: 'failure',
        error: result.error.code,
        request_id: req.id,
      },
      'signals bundle request refused',
    );
    return httpError(isAzp ? 'FORBIDDEN' : 'UNAUTHORIZED');
  }
  if (!isServiceAccount(result.context.preferredUsername)) {
    logger.warn(
      {
        operation: 'signalsBundle.serve',
        status: 'failure',
        error: 'NOT_SERVICE_ACCOUNT',
        request_id: req.id,
      },
      'signals bundle request refused',
    );
    return httpError('FORBIDDEN', {
      detail: 'Only a service-account token may fetch this bundle.',
    });
  }
  return null;
}

/**
 * Registers the Signals OPA bundle route.
 *
 * @param app - The Fastify instance to attach the route to.
 */
export function registerOpaBundleRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  // The 200 reply is a gzipped tar and the 304 has no body, so neither has a response schema.
  app.get<{ Params: { bundle: string }; Reply: Buffer | undefined }>(
    '/v1/opa/bundles/:bundle',
    {
      config: { rbac: { access: 'service' } },
      schema: {
        tags: ['opa'],
        operationId: 'getOpaBundle',
        summary: 'Download the OPA bundle for Signals',
        description:
          'An OPA bundle (gzipped tar) holding the access policy (rbac, signals.decision), the role catalogue and the org tree. Requires a client-credentials token from a client in SIGNALS_BUNDLE_ALLOWED_AZP (default signals-api). Answers 304 with no body when If-None-Match matches the ETag. The only bundle is signals.tar.gz; any other name is 404.',
        security: [{ bearerAuth: [] }],
        params: z.object({ bundle: z.string().describe('Bundle file name: signals.tar.gz.') }),
        response: {
          ...errorResponses(401, 403, 404, 503),
        },
      },
    },
    async (req, reply) => {
      const refused = await requireSignalsClient(req);
      if (refused) throw refused;
      if (req.params.bundle !== SIGNALS_BUNDLE_FILE) throw httpError('NOT_FOUND');

      const res = await getSignalsBundle();
      if (!res.success) {
        throw httpError('SIGNALS_BUNDLE_UNAVAILABLE', { cause: res.error });
      }
      const bundle = res.value;
      reply.header('etag', bundle.etag).header('cache-control', CACHE_CONTROL);
      if (matchesEtag(req.headers['if-none-match'], bundle.etag)) {
        return reply.code(304).send(undefined);
      }
      return reply.type('application/gzip').send(bundle.bytes);
    },
  );
}
