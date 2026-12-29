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
import { getConsoleActor } from './console-actor';
import { consoleReadOptional } from './console-api.server';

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

/** A text value; missing, null or of another type reads as not set. */
const text = z.string().nullish().catch(undefined);
/** A number value; missing, null or of another type reads as not set. */
const count = z.number().nullish().catch(undefined);
/** A yes / no value; missing, null or of another type reads as not set. */
const flag = z.boolean().nullish().catch(undefined);
/** A list of texts; missing or malformed reads as not set. */
const texts = z.array(z.string()).optional().catch(undefined);
/** Labels keyed by value; missing or malformed reads as not set. */
const labels = z.record(z.string(), z.string()).optional().catch(undefined);

/**
 * A group of values that may be missing. A group that is not an object reads
 * as not set, and so does each value in it, so one bad field never fails the
 * whole read.
 */
function group<T extends z.ZodRawShape>(shape: T) {
  return z.object(shape).optional().catch(undefined);
}

/** A list of groups; missing or malformed reads as empty. */
function groups<T extends z.ZodRawShape>(shape: T) {
  return z.array(z.object(shape)).catch([]).optional();
}

/** Limits of one campaign channel. */
const campaignLimits = group({
  max_items: count,
  submit_window_seconds: count,
  submit_max: count,
  max_active_per_org: count,
});

/** Body of `GET /v1/instance/settings`. Every group and value is optional here. */
const InstanceSettingsSchema = z.object({
  instance: group({ description: text }),
  profile_types: groups({
    domain: text,
    identity_fields: group({ name: text, phone: text, email: text }),
  }),
  onboarding: group({
    bulk_max_rows: count,
    presume_consent: flag,
    csv_array_delimiter: text,
    public_submit_rate: group({ window_seconds: count, max: count }),
    invite_max_recipients: count,
    registration_pending_grace_ms: count,
    phone_countries: groups({ country: text, code: text }),
  }),
  access: group({ rbac_mode: text, admin_emails: texts }),
  communication: group({
    support: group({
      enabled: flag,
      email: text,
      attachment_max_files: count,
      attachment_max_total_bytes: count,
    }),
    campaigns: group({ export: campaignLimits, voice: campaignLimits, email: campaignLimits }),
  }),
  integrations: group({
    signals: group({
      configured: flag,
      base_url: text,
      auth_mode: text,
      item_network: text,
      acting_org_id: text,
    }),
    storage: group({ provider: text, bucket: text, region: text }),
  }),
});
export type InstanceSettings = z.infer<typeof InstanceSettingsSchema>;

/** The parts of `GET /v1/aggregator-config` the Settings pages show, all optional here. */
const PublicConfigSchema = z.object({
  aggregator: group({ name: text, legal_name: text, contact_email: text }),
  brand: group({
    short_name: text,
    long_name: text,
    tagline: text,
    url_slug: text,
    primary_color: text,
    accent_color: text,
    attribution: groups({ label: text, name: text }),
  }),
  network: group({ id: text, display_name: text }),
  domains: groups({
    id: text,
    plural_label: text,
    singular_label: text,
    item_type: text,
    guardian_consent_required: flag,
    go_live_required: texts,
    verification: group({ enabled: flag }),
  }),
  dashboardBuckets: group({
    by_status: labels,
    by_initiated_action_status: labels,
    by_received_action_status: labels,
  }),
  registration_modes: z
    .record(z.string(), group({ submission_shape: text, signals_cta: flag }))
    .optional()
    .catch(undefined),
  signals_ui_urls: labels,
  features: group({ custom_roles: flag, owner_self_add: text }),
  bulk_upload_max_bytes: count,
  organisation: group({ invite_role_label: text }),
});
export type PublicConfig = z.infer<typeof PublicConfigSchema>;

/** The parts of `GET /v1/org/hierarchy` the Settings pages show, all optional here. */
const HierarchySchema = z.object({
  limits: group({ max_depth: count, max_children: count, max_total_orgs: count }),
  total_orgs: count,
});
export type Hierarchy = z.infer<typeof HierarchySchema>;

/**
 * Everything the Settings pages render. A read that failed is `null`; the
 * pages then leave its values out.
 */
export interface SettingsData {
  settings: InstanceSettings | null;
  config: PublicConfig | null;
  hierarchy: Hierarchy | null;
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
 * A read that fails or answers with an unexpected body gives `null` for that
 * source, so the page still renders with the rest.
 *
 * @returns The three reads.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readSettingsData(): Promise<SettingsData> {
  await requireNetworkAdminPage();
  const [settings, config, hierarchy] = await Promise.all([
    consoleReadOptional('/v1/instance/settings', InstanceSettingsSchema),
    consoleReadOptional('/v1/aggregator-config', PublicConfigSchema),
    consoleReadOptional('/v1/org/hierarchy', HierarchySchema),
  ]);
  return { settings, config, hierarchy };
}
