/**
 * Reads for the console's Configuration settings page (`apps/web`): the instance
 * configuration the network admin sees, read-only.
 *
 * Three API reads feed the pages: the public aggregator config, the tree
 * limits and the admin-only instance settings.
 *
 * @module apps/web/src/lib/instance-settings.server
 */

import { notFound } from 'next/navigation';
import { z } from 'zod';
import { OrgHierarchyResponseSchema } from '@aggregator-dpg/shared-primitives/user-org';
import { getConsoleActor } from './console-actor';
import { consoleRead } from './console-api.server';

/** The tabs of the Configuration page, in display order; the value is the `?tab=` query value. */
export const SETTINGS_SECTIONS = [
  'instance',
  'profile-types',
  'onboarding',
  'organisations',
  'communication',
  'integrations',
] as const;
export type SettingsSection = (typeof SETTINGS_SECTIONS)[number];

/** Path of the Configuration settings page. */
export const SETTINGS_CONFIGURATION_PATH = '/console/settings/configuration';

/** Limits of one campaign channel. */
const CampaignLimitsSchema = z.object({
  max_items: z.number(),
  submit_window_seconds: z.number(),
  submit_max: z.number(),
  max_active_per_org: z.number(),
});

/** Body of `GET /v1/instance/settings`. */
const InstanceSettingsSchema = z.object({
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
      identity_fields: z.object({
        name: z.string(),
        phone: z.string(),
        email: z.string().optional(),
      }),
    }),
  ),
  onboarding: z.object({
    bulk_max_rows: z.number(),
    presume_consent: z.boolean(),
    csv_array_delimiter: z.string(),
    public_submit_rate: z.object({ window_seconds: z.number(), max: z.number() }),
    invite_max_recipients: z.number(),
    registration_pending_grace_ms: z.number(),
    phone_countries: z.array(z.object({ country: z.string(), code: z.string() })),
  }),
  access: z.object({ rbac_mode: z.string(), admin_emails: z.array(z.string()) }),
  communication: z.object({
    support: z.object({
      enabled: z.boolean(),
      email: z.string().nullable(),
      attachment_max_files: z.number(),
      attachment_max_total_bytes: z.number(),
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
      auth_mode: z.string(),
      item_network: z.string(),
      acting_org_id: z.string().nullable(),
    }),
    storage: z.object({ provider: z.string(), bucket: z.string(), region: z.string() }),
  }),
});
export type InstanceSettings = z.infer<typeof InstanceSettingsSchema>;

/** The parts of `GET /v1/aggregator-config` the Settings pages show. */
const PublicConfigSchema = z.object({
  aggregator: z.object({
    name: z.string(),
    legal_name: z.string().optional(),
    contact_email: z.string().optional(),
  }),
  brand: z.object({
    short_name: z.string(),
    long_name: z.string(),
    tagline: z.string().optional(),
    url_slug: z.string(),
    primary_color: z.string().optional(),
    accent_color: z.string().optional(),
    attribution: z.array(z.object({ label: z.string(), name: z.string() })).optional(),
  }),
  network: z.object({ id: z.string(), display_name: z.string().optional() }),
  domains: z.array(
    z.object({
      id: z.string(),
      label: z.string(),
      plural_label: z.string(),
      singular_label: z.string(),
      item_type: z.string(),
      guardian_consent_required: z.boolean().optional(),
      go_live_required: z.array(z.string()).optional(),
      verification: z.object({ enabled: z.boolean() }).optional(),
    }),
  ),
  dashboardBuckets: z
    .object({
      by_status: z.record(z.string(), z.string()).optional(),
      by_initiated_action_status: z.record(z.string(), z.string()).optional(),
      by_received_action_status: z.record(z.string(), z.string()).optional(),
    })
    .optional(),
  registration_modes: z
    .record(
      z.string(),
      z.object({ submission_shape: z.string().optional(), signals_cta: z.boolean().optional() }),
    )
    .optional(),
  signals_ui_urls: z.record(z.string(), z.string()).optional(),
  features: z
    .object({ custom_roles: z.boolean().optional(), owner_self_add: z.string().optional() })
    .optional(),
  bulk_upload_max_bytes: z.number().optional(),
  organisation: z.object({ invite_role_label: z.string().optional() }).optional(),
});
export type PublicConfig = z.infer<typeof PublicConfigSchema>;

/** Everything the Settings pages render. */
export interface SettingsData {
  settings: InstanceSettings;
  config: PublicConfig;
  hierarchy: z.infer<typeof OrgHierarchyResponseSchema>;
}

/**
 * Lets only the network admin past; anyone else gets "not found".
 *
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function requireNetworkAdminPage(): Promise<void> {
  const actor = await getConsoleActor();
  if (!actor.ok || actor.me.kind === 'coordinator' || !actor.me.is_network_admin) notFound();
}

/**
 * Reads the configuration the Settings pages show.
 *
 * @returns The three reads, each checked against its schema.
 * @throws Navigation (redirect / notFound) when a read is refused.
 */
export async function readSettingsData(): Promise<SettingsData> {
  await requireNetworkAdminPage();
  const [settings, config, hierarchy] = await Promise.all([
    consoleRead('/v1/instance/settings', InstanceSettingsSchema),
    consoleRead('/v1/aggregator-config', PublicConfigSchema),
    consoleRead('/v1/org/hierarchy', OrgHierarchyResponseSchema),
  ]);
  return { settings, config, hierarchy };
}
