/**
 * Instance settings route of the api app.
 *
 *   GET /v1/instance/settings        the instance configuration, read-only (network admin)
 *   GET /v1/instance/profile-types   the attributes of each profile type (network admin)
 *
 * The console's Settings pages read it. The response is built from a fixed
 * list of fields. Secrets, keys and connection strings are never included.
 *
 * @module apps/api/routes/v1-instance
 */

import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import {
  AttributeConfigSchema,
  SchemaAttributesSchema,
  attributeConfig,
  schemaAttributes,
} from '@aggregator-dpg/network-config/attributes';
import { IdentitySelectorsSchema } from '@aggregator-dpg/network-config/interface';
import { phoneCountryInfo } from '@aggregator-dpg/shared-primitives/phone';
import {
  config,
  pendingRegistrationRetentionMs,
  supportAttachmentLimits,
  supportEmail,
  CREDENTIAL_PROVIDER_USES,
  providerKeysFor,
} from '../config.js';
import { httpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { isNetworkAdmin, requireActor } from '../services/auth/actor/index.js';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';
import { getNetworkConfig } from '../services/network-config.js';
import { PLACEHOLDER_OWNER_EMAIL } from '../services/organisation-root.js';
import { getOrganisationStore } from '../services/organisation-store/index.js';
import { getSignalStackWriter } from '../services/signalstack.js';

/** Limits of one campaign channel. */
const CampaignLimitsSchema = z.object({
  max_items: z.number().int(),
  submit_window_seconds: z.number().int(),
  submit_max: z.number().int(),
  max_active_per_org: z.number().int(),
});

/** Response of `GET /v1/instance/settings`, grouped as the console pages show it. */
export const InstanceSettingsResponseSchema = z.object({
  instance: z.object({
    environment: z.string().nullable(),
    description: z.string().nullable(),
    portal_url: z.string(),
    public_link_base_url: z.string(),
  }),
  profile_types: z.array(
    z.object({
      domain: z.string(),
      item_type: z.string(),
      identity_fields: IdentitySelectorsSchema,
    }),
  ),
  onboarding: z.object({
    presume_consent: z.boolean(),
    csv_array_delimiter: z.string(),
    public_submit_rate: z.object({ window_seconds: z.number().int(), max: z.number().int() }),
    invite_max_recipients: z.number().int(),
    registration_pending_kept_ms: z.number().int(),
    phone_countries: z.array(z.object({ country: z.string(), code: z.string() })),
  }),
  access: z.object({
    rbac_mode: z.enum(['off', 'log', 'enforce']),
    network_admin_email: z.string().nullable(),
  }),
  communication: z.object({
    support: z.object({
      enabled: z.boolean(),
      email: z.string().nullable(),
      attachment_max_files: z.number().int(),
      attachment_max_total_bytes: z.number().int(),
    }),
    campaigns: z.object({
      export: CampaignLimitsSchema,
      voice: CampaignLimitsSchema,
      email: CampaignLimitsSchema,
    }),
  }),
  integrations: z.object({
    signals: z.object({
      configured: z.boolean(),
      base_url: z.string().nullable(),
      auth_mode: z.enum(['apikey', 'bearer']),
      item_network: z.string(),
      acting_org_id: z.string().nullable(),
    }),
    storage: z.object({
      provider: z.string(),
      bucket: z.string(),
      region: z.string(),
    }),
  }),
  verification: z.object({
    credential_providers: z
      .array(z.string())
      .describe('Keys of the credential providers a VC config may name: those enabled for `vc`.'),
    providers: z
      .array(
        z.object({
          key: z.string(),
          uses: z
            .array(z.enum(CREDENTIAL_PROVIDER_USES))
            .describe('What the provider is enabled for; at least one.'),
        }),
      )
      .describe('The credential providers of the deployment, in the order of the setting.'),
  }),
});
export type InstanceSettingsResponse = z.infer<typeof InstanceSettingsResponseSchema>;

/**
 * The email of the network admin: the owner of the root organisation.
 *
 * @returns The owner's email, or null while the root still has its placeholder owner.
 * @throws {HttpError} DB_UNAVAILABLE when the root cannot be read.
 */
async function networkAdminEmail(): Promise<string | null> {
  const root = await getOrganisationStore().findRoot();
  if (!root.ok) {
    throw httpError('DB_UNAVAILABLE', {
      cause: new Error(root.error.message),
      fields: { sub_operation: 'orgStore.findRoot' },
    });
  }
  const email = root.value?.ownerEmail;
  return email && email !== PLACEHOLDER_OWNER_EMAIL ? email : null;
}

/**
 * Builds the settings response from the loaded configuration.
 *
 * @returns The grouped settings, without any secret.
 */
async function readInstanceSettings(): Promise<InstanceSettingsResponse> {
  const cfg = await getNetworkConfig();
  const support = supportEmail();
  const attachments = supportAttachmentLimits();
  return {
    instance: {
      environment: config.INSTANCE_ENV ?? null,
      description: cfg.network.description ?? null,
      portal_url: config.PUBLIC_PORTAL_URL,
      public_link_base_url: config.PUBLIC_LINK_BASE_URL,
    },
    profile_types: cfg.domainIds.flatMap((id) => {
      const d = cfg.domains[id];
      return d ? [{ domain: d.id, item_type: d.itemType, identity_fields: d.identity }] : [];
    }),
    onboarding: {
      presume_consent: cfg.aggregator.onboarding.presume_consent,
      csv_array_delimiter: cfg.aggregator.network.csv_array_delimiter,
      public_submit_rate: {
        window_seconds: config.PUBLIC_SUBMIT_RATE_WINDOW_SECONDS,
        max: config.PUBLIC_SUBMIT_RATE_MAX_PER_WINDOW,
      },
      invite_max_recipients: config.INVITE_MINT_MAX_RECIPIENTS,
      registration_pending_kept_ms: pendingRegistrationRetentionMs(),
      phone_countries: config.PHONE_COUNTRIES.map((country) => ({
        country,
        code: phoneCountryInfo(country).code,
      })),
    },
    access: { rbac_mode: config.RBAC_MODE, network_admin_email: await networkAdminEmail() },
    communication: {
      support: {
        enabled: support !== undefined,
        email: support ?? null,
        attachment_max_files: attachments.maxFiles,
        attachment_max_total_bytes: attachments.maxTotalBytes,
      },
      campaigns: {
        export: {
          max_items: config.CAMPAIGN_EXPORT_MAX_ITEMS,
          submit_window_seconds: config.CAMPAIGN_EXPORT_SUBMIT_WINDOW_SECONDS,
          submit_max: config.CAMPAIGN_EXPORT_SUBMIT_MAX,
          max_active_per_org: config.CAMPAIGN_EXPORT_MAX_ACTIVE_PER_ORG,
        },
        voice: {
          max_items: config.CAMPAIGN_VOICE_MAX_ITEMS,
          submit_window_seconds: config.CAMPAIGN_VOICE_SUBMIT_WINDOW_SECONDS,
          submit_max: config.CAMPAIGN_VOICE_SUBMIT_MAX,
          max_active_per_org: config.CAMPAIGN_VOICE_MAX_ACTIVE_PER_ORG,
        },
        email: {
          max_items: config.CAMPAIGN_EMAIL_MAX_ITEMS,
          submit_window_seconds: config.CAMPAIGN_EMAIL_SUBMIT_WINDOW_SECONDS,
          submit_max: config.CAMPAIGN_EMAIL_SUBMIT_MAX,
          max_active_per_org: config.CAMPAIGN_EMAIL_MAX_ACTIVE_PER_ORG,
        },
      },
    },
    integrations: {
      signals: {
        configured: getSignalStackWriter() !== null,
        base_url: config.SIGNALSTACK_BASE_URL ?? null,
        auth_mode: config.SIGNALSTACK_AUTH_MODE,
        item_network: config.SIGNALSTACK_ITEM_NETWORK,
        acting_org_id: config.SIGNALSTACK_ACTING_ORG_ID ?? null,
      },
      storage: {
        provider: config.STORAGE_PROVIDER,
        bucket: config.S3_BUCKET,
        region: config.S3_REGION,
      },
    },
    verification: {
      credential_providers: providerKeysFor(config.CREDENTIAL_PROVIDERS, 'vc'),
      providers: config.CREDENTIAL_PROVIDERS.map(({ key, uses }) => ({ key, uses: [...uses] })),
    },
  };
}

/** Response of `GET /v1/instance/profile-types`. */
export const InstanceProfileTypesResponseSchema = z.object({
  profile_types: z.array(
    z.object({
      domain: z.string(),
      singular_label: z.string(),
      plural_label: z.string(),
      verification: AttributeConfigSchema,
      item_types: z.array(
        SchemaAttributesSchema.extend({ item_type: z.string(), default: z.boolean() }),
      ),
    }),
  ),
});
type InstanceProfileTypesResponse = z.infer<typeof InstanceProfileTypesResponseSchema>;

/**
 * The profile types response of each loaded network config.
 *
 * The network config is loaded once per process, so the response is built once
 * and reused. A replaced config gets its own entry.
 */
const profileTypesByConfig = new WeakMap<ResolvedNetworkConfig, InstanceProfileTypesResponse>();

/**
 * Lists the attributes of every item schema of every profile type, with the
 * profile type's verification settings from `config.json`.
 *
 * @returns The profile types in configuration order, the default item type first.
 */
function buildInstanceProfileTypes(cfg: ResolvedNetworkConfig): InstanceProfileTypesResponse {
  return {
    profile_types: cfg.domainIds.flatMap((id) => {
      const d = cfg.domains[id];
      if (!d) return [];
      const features = cfg.features?.domains[id];
      const others = Object.entries(
        cfg.network.domains.find((domain) => domain.id === id)?.item_schemas ?? {},
      ).filter(([itemType]) => itemType !== d.itemType);
      return [
        {
          domain: d.id,
          singular_label: d.singularLabel,
          plural_label: d.pluralLabel,
          verification: attributeConfig(features?.verification),
          item_types: [
            { item_type: d.itemType, default: true, ...schemaAttributes(d.schema) },
            ...others.map(([itemType, schema]) => ({
              item_type: itemType,
              default: false,
              ...schemaAttributes(schema),
            })),
          ],
        },
      ];
    }),
  };
}

/** Returns the profile types of the loaded network config, built on first use. */
async function readInstanceProfileTypes(): Promise<InstanceProfileTypesResponse> {
  const cfg = await getNetworkConfig();
  const known = profileTypesByConfig.get(cfg);
  if (known) return known;
  const built = buildInstanceProfileTypes(cfg);
  profileTypesByConfig.set(cfg, built);
  return built;
}

/**
 * Registers the `/v1/instance/*` console routes.
 *
 * @param base - Fastify instance to attach the routes to.
 */
export function registerV1InstanceRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();
  app.get(
    '/v1/instance/settings',
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'getInstanceSettings',
        security: [{ bearerAuth: [] }],
        summary: 'The instance configuration, read-only (network admin)',
        description:
          'Read-only. Settings of this instance that GET /v1/aggregator-config does not carry: environment and URLs, identity fields per profile type, onboarding limits, access mode, support and campaign limits, the Signals and storage bindings, and the credential providers a verification config may name. Built from a fixed list of fields; secrets, keys and connection strings are never included.',
        response: { 200: InstanceSettingsResponseSchema, ...errorResponses(401, 403, 503) },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      return reply.status(200).send(await readInstanceSettings());
    },
  );
  app.get(
    '/v1/instance/profile-types',
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'getInstanceProfileTypes',
        security: [{ bearerAuth: [] }],
        summary: 'The attributes of each profile type (network admin)',
        description:
          'Read-only. Each profile type of this instance with the attributes of its item schemas, grouped by form section: key, label, type, required, private, conditional, allowed values and validation rules. Also the `verification` settings of the profile type from the instance config file: whether it is on, its level, and which attributes it uses and requires. Definitions only; no participant data.',
        response: { 200: InstanceProfileTypesResponseSchema, ...errorResponses(401, 403, 503) },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      return reply.status(200).send(await readInstanceProfileTypes());
    },
  );
}
