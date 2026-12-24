/**
 * Contact-support endpoints of the aggregator API (`@aggregator-dpg/api`).
 *
 *   GET  /v1/support/config → whether SUPPORT_EMAIL is set, plus attachment
 *                             limits and accepted content types.
 *   POST /v1/support        → emails the submission and any image/video/audio
 *                             attachments to SUPPORT_EMAIL.
 *
 * An active coordinator, an organisation owner or the network admin may submit.
 */

import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  renderSupportRequest,
  generateSupportReference,
  getEmailBrand,
} from '../services/email-templates/index.js';
import { httpError } from '../errors/http-error.js';
import { ContactPhoneField } from '../services/phone.js';
import { errorResponses } from '../errors/openapi.js';
import { supportEmail, supportCc, supportPortalLink, supportAttachmentLimits } from '../config.js';
import { checkSupportRate } from '../services/support-rate.js';
import {
  SUPPORT_ALLOWED_CONTENT_TYPES,
  SUPPORT_ALLOWED_EXTENSIONS,
  supportBodyLimitBytes,
  validateSupportAttachments,
} from '../services/support-attachments.js';
import { callerFromAny, recordRouteCaller } from '../services/authz/index.js';
import { requireActor, type ResolvedCaller } from '../services/auth/actor/index.js';
import { getEmailTransport } from '../services/notify/transport.js';
import {
  splitSupportRecipients,
  supportIdempotencyKey,
  supportRequestContent,
  toNotifyAttachments,
} from '../services/notify/values.js';

const SupportRequestSchema = z
  .object({
    name: z.string().trim().min(1).max(200),
    email: z.email().max(320).optional(),
    phone: ContactPhoneField.optional(),
    type: z.enum(['complaint', 'support_request']),
    details: z.string().trim().min(1).max(5000),
    consent: z.literal(true),
    // Count, size and type limits are checked in the handler by
    // validateSupportAttachments, so each rejection names the file.
    attachments: z
      .array(
        z.object({
          filename: z.string().min(1).max(255),
          contentType: z.string().min(1).max(127),
          /** Base64, no `data:` prefix. */
          data: z.string().min(1),
        }),
      )
      .optional(),
  })
  .strict()
  // At least one contact channel is required so support can reply. A failure
  // is a 400 SCHEMA_VALIDATION.
  .refine((body) => Boolean(body.email) || Boolean(body.phone), {
    message: 'Provide at least one of email or phone so support can reach you.',
    path: ['email'],
  });

/**
 * Registers the contact-support routes on the given Fastify instance.
 *
 * @param app - The Fastify instance to attach routes to.
 */
export function registerSupportRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  app.get(
    '/v1/support/config',
    {
      config: { rbac: { access: 'signed_in' } },
      schema: {
        tags: ['support'],
        summary: 'Whether the contact-support form is enabled',
        description:
          'Reports whether SUPPORT_EMAIL is configured on this instance, plus the attachment limits and accepted content types. The web app hides the "Contact support" entry point when disabled, and validates files against these limits before uploading them.',
        security: [{ bearerAuth: [] }],
        response: {
          200: z.object({
            enabled: z.boolean(),
            maxTotalBytes: z.number().int().positive(),
            maxFiles: z.number().int().positive(),
            allowedTypes: z.array(z.string()),
            /** Picker hint only — validation is MIME-based. */
            allowedExtensions: z.array(z.string()),
          }),
          ...errorResponses(401, 403),
        },
      },
    },
    async (req, reply) => {
      await requireSupportCaller(req);
      // Served to the web form so its checks match this API's.
      const limits = supportAttachmentLimits();
      return reply.send({
        enabled: Boolean(supportEmail()),
        maxTotalBytes: limits.maxTotalBytes,
        maxFiles: limits.maxFiles,
        allowedTypes: [...SUPPORT_ALLOWED_CONTENT_TYPES],
        allowedExtensions: [...SUPPORT_ALLOWED_EXTENSIONS],
      });
    },
  );

  app.post(
    '/v1/support',
    {
      config: { rbac: { access: 'signed_in' } },
      schema: {
        tags: ['support'],
        summary: 'Send a contact-support message',
        description:
          'Emails the submitted complaint/support request to SUPPORT_EMAIL (and SUPPORT_CC_EMAIL when set), with Reply-To set to the submitter email so support can reply directly. Each submission carries a SUP-YYYYMMDD-XXXXXX reference.',
        security: [{ bearerAuth: [] }],
        body: SupportRequestSchema,
        response: {
          201: z.object({ ok: z.boolean(), reference: z.string() }),
          ...errorResponses(400, 401, 403, 429, 502, 503),
        },
      },
      // Body limit derived from the attachment budget (base64 adds about a third).
      // Other routes keep Fastify's 1MB default.
      bodyLimit: supportBodyLimitBytes(supportAttachmentLimits().maxTotalBytes),
    },
    async (req, reply) => {
      const { actor, auth } = await requireSupportCaller(req);
      const log = req.log.child({ operation: 'support.submit', actor: auth.subject });
      const start = Date.now();

      const recipient = supportEmail();
      if (!recipient) {
        throw httpError('SUPPORT_NOT_CONFIGURED');
      }

      // Validated by the route's `body` schema. Use the submitted name, email and
      // phone; the coordinator may have edited the prefilled values.
      const { name, email, phone, type, details, attachments } = req.body;

      // Count against the per-user cap before validating the body, so
      // rejected submissions also use a slot. Runs after the 503 check. Fails open
      // on a Redis error.
      const rate = await checkSupportRate(auth.subject);
      if (!rate.allowed) {
        throw httpError('RATE_LIMITED', {
          detail: 'Too many support submissions; please try again later.',
          fields: { retryAfterSeconds: rate.retryAfterSeconds },
        });
      }

      const checked = validateSupportAttachments(attachments, supportAttachmentLimits());
      if (!checked.ok) {
        throw httpError(checked.error, { detail: checked.detail });
      }

      const reference = generateSupportReference();
      const vars = {
        type,
        name,
        email: email ?? null,
        phone: phone ?? null,
        details,
        reference,
        link: supportPortalLink(),
        // Brand short-name set at boot (setEmailBrand).
        teamName: getEmailBrand().short_name,
        submittedAt: new Date(),
        attachments: checked.attachments.map(({ filename, bytes }) => ({ filename, bytes })),
      };
      const files = checked.attachments.map(({ filename, contentType, content }) => ({
        filename,
        contentType,
        content,
      }));

      const cc = supportCc();
      const sent = await getEmailTransport().send(
        {
          mail: () => ({
            to: recipient,
            ...(cc ? { cc } : {}),
            ...renderSupportRequest(vars),
            ...(email ? { replyTo: email } : {}),
            ...(files.length ? { attachments: files } : {}),
          }),
          event: () => {
            const recipients = splitSupportRecipients(recipient, cc);
            return {
              to: { email: recipients.to },
              ...(recipients.cc.length ? { cc: recipients.cc } : {}),
              ...(email ? { reply_to: email } : {}),
              ...(files.length ? { attachments: toNotifyAttachments(files) } : {}),
              idempotency_key: supportIdempotencyKey(reference),
              ...supportRequestContent(vars),
            };
          },
        },
        { log, requestId: req.id },
      );

      if (!sent.success) {
        log.error({
          status: 'failure',
          latency_ms: Date.now() - start,
          error: sent.error.message,
          error_type: sent.error.reason,
          reference,
        });
        throw httpError('SUPPORT_SEND_FAILED', { cause: sent.error });
      }

      log.info({
        status: 'success',
        latency_ms: Date.now() - start,
        aggregator_id: auth.userId ?? null,
        caller_type: actor.userType,
        reference,
        attachment_count: checked.attachments.length,
        attachment_bytes: checked.attachments.reduce((sum, a) => sum + a.bytes, 0),
      });
      return reply.code(201).send({ ok: true, reference });
    },
  );
}

/**
 * Returns the caller, resolved as the console resolves it: an active
 * coordinator, an organisation owner or the network admin.
 *
 * @throws {HttpError} `UNAUTHORIZED` (no / bad token), `FORBIDDEN` (service
 *   account or wrong client), `USER_NOT_PROVISIONED`, `NOT_APPROVED` (a
 *   coordinator not active yet), `NOT_ORG_ADMIN` (an owner with no active
 *   organisation).
 */
async function requireSupportCaller(req: FastifyRequest): Promise<ResolvedCaller> {
  const caller = await requireActor(req, { allowCoordinator: true });
  await recordRouteCaller(req, callerFromAny(caller.auth));
  return caller;
}
