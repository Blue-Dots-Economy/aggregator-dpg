/**
 * Turns the instance configuration into the cards each Settings page shows
 * (`apps/web`). Pure: no reads, so it is unit-tested directly.
 *
 * @module apps/web/src/lib/instance-settings-cards
 */

import type { SettingsData, SettingsSection } from './instance-settings.server';

/** A value as read from the configuration, before it is turned into text. */
export type SettingValue = string | number | boolean | null | undefined | readonly string[];

/** One label / value row. `field` is the key under `console.settings.fields`. */
export interface SettingsRow {
  field: string;
  value: SettingValue;
}

/**
 * One card of a Settings page.
 *
 * `card` is the key under `console.settings.cards`. `name` is set when the
 * same card repeats, once per profile type or campaign channel.
 */
export interface SettingsCard {
  card: string;
  name?: string;
  rows: SettingsRow[];
}

const BYTES_PER_MB = 1024 * 1024;
const MS_PER_HOUR = 60 * 60 * 1000;

/** Bucket labels as "key: label" entries. */
function bucketList(buckets: Record<string, string> | undefined): string[] {
  return Object.entries(buckets ?? {}).map(([key, label]) => `${key}: ${label}`);
}

/**
 * Builds the cards of one Settings page.
 *
 * @param section - The page.
 * @param data - The configuration reads.
 * @param languages - The enabled interface languages.
 * @returns The page's cards, in display order.
 */
export function settingsCards(
  section: SettingsSection,
  { settings, config, hierarchy }: SettingsData,
  languages: readonly string[],
): SettingsCard[] {
  switch (section) {
    case 'instance':
      return [
        {
          card: 'identity',
          rows: [
            { field: 'instance_name', value: config.aggregator.name },
            { field: 'legal_name', value: config.aggregator.legal_name },
            { field: 'contact_email', value: config.aggregator.contact_email },
            { field: 'network_id', value: config.network.id },
            { field: 'network_name', value: config.network.display_name },
            { field: 'description', value: settings.instance.description },
          ],
        },
        {
          card: 'brand',
          rows: [
            { field: 'short_name', value: config.brand.short_name },
            { field: 'long_name', value: config.brand.long_name },
            { field: 'tagline', value: config.brand.tagline },
            { field: 'url_slug', value: config.brand.url_slug },
            { field: 'primary_color', value: config.brand.primary_color },
            { field: 'accent_color', value: config.brand.accent_color },
            {
              field: 'attribution',
              value: (config.brand.attribution ?? []).map((a) => `${a.label} ${a.name}`),
            },
          ],
        },
        {
          card: 'environment',
          rows: [
            { field: 'environment', value: settings.instance.environment },
            { field: 'portal_url', value: settings.instance.portal_url },
            { field: 'public_link_base_url', value: settings.instance.public_link_base_url },
          ],
        },
        { card: 'languages', rows: [{ field: 'enabled_languages', value: languages }] },
      ];

    case 'profile-types':
      return [
        ...config.domains.map((d): SettingsCard => {
          const identity = settings.profile_types.find((p) => p.domain === d.id)?.identity_fields;
          return {
            card: 'profile_type',
            name: d.plural_label,
            rows: [
              { field: 'domain_id', value: d.id },
              { field: 'singular_label', value: d.singular_label },
              { field: 'plural_label', value: d.plural_label },
              { field: 'item_type', value: d.item_type },
              { field: 'name_field', value: identity?.name },
              { field: 'phone_field', value: identity?.phone },
              { field: 'email_field', value: identity?.email },
              { field: 'guardian_consent_required', value: d.guardian_consent_required },
              { field: 'go_live_required', value: d.go_live_required },
              { field: 'verification_enabled', value: d.verification?.enabled },
            ],
          };
        }),
        {
          card: 'dashboard_buckets',
          rows: [
            { field: 'by_status', value: bucketList(config.dashboardBuckets?.by_status) },
            {
              field: 'by_initiated_action_status',
              value: bucketList(config.dashboardBuckets?.by_initiated_action_status),
            },
            {
              field: 'by_received_action_status',
              value: bucketList(config.dashboardBuckets?.by_received_action_status),
            },
          ],
        },
      ];

    case 'onboarding':
      return [
        {
          card: 'bulk_upload',
          rows: [
            { field: 'bulk_max_rows', value: settings.onboarding.bulk_max_rows },
            {
              field: 'bulk_max_mb',
              value:
                config.bulk_upload_max_bytes === undefined
                  ? undefined
                  : Math.round(config.bulk_upload_max_bytes / BYTES_PER_MB),
            },
            { field: 'csv_array_delimiter', value: settings.onboarding.csv_array_delimiter },
            { field: 'presume_consent', value: settings.onboarding.presume_consent },
          ],
        },
        ...Object.entries(config.registration_modes ?? {}).map(([key, mode]): SettingsCard => ({
          card: 'registration_mode',
          name: key,
          rows: [
            { field: 'submission_shape', value: mode.submission_shape },
            { field: 'signals_cta', value: mode.signals_cta },
          ],
        })),
        {
          card: 'public_registration',
          rows: [
            { field: 'submit_max', value: settings.onboarding.public_submit_rate.max },
            {
              field: 'submit_window_seconds',
              value: settings.onboarding.public_submit_rate.window_seconds,
            },
            {
              field: 'signals_ui_urls',
              value: Object.entries(config.signals_ui_urls ?? {}).map(
                ([domain, url]) => `${domain}: ${url}`,
              ),
            },
          ],
        },
        {
          card: 'invites',
          rows: [
            { field: 'invite_max_recipients', value: settings.onboarding.invite_max_recipients },
            {
              field: 'pending_grace_hours',
              value: Math.round(settings.onboarding.registration_pending_grace_ms / MS_PER_HOUR),
            },
          ],
        },
        {
          card: 'phone_numbers',
          rows: [
            {
              field: 'phone_countries',
              value: settings.onboarding.phone_countries.map((c) => `${c.country} ${c.code}`),
            },
          ],
        },
      ];

    case 'organisations':
      return [
        {
          card: 'hierarchy',
          rows: [
            { field: 'max_depth', value: hierarchy.limits.max_depth },
            { field: 'max_children', value: hierarchy.limits.max_children },
            { field: 'max_total_orgs', value: hierarchy.limits.max_total_orgs },
            { field: 'total_orgs', value: hierarchy.total_orgs },
          ],
        },
        {
          card: 'roles',
          rows: [
            { field: 'invite_role_label', value: config.organisation?.invite_role_label },
            { field: 'custom_roles', value: config.features?.custom_roles },
            { field: 'owner_self_add', value: config.features?.owner_self_add },
          ],
        },
        {
          card: 'access_control',
          rows: [{ field: 'rbac_mode', value: settings.access.rbac_mode }],
        },
        {
          card: 'network_admins',
          rows: [{ field: 'admin_emails', value: settings.access.admin_emails }],
        },
      ];

    case 'communication': {
      const { support, campaigns } = settings.communication;
      return [
        {
          card: 'support',
          rows: [
            { field: 'support_enabled', value: support.enabled },
            { field: 'support_email', value: support.email },
            { field: 'attachment_max_files', value: support.attachment_max_files },
            {
              field: 'attachment_max_mb',
              value: Math.round(support.attachment_max_total_bytes / BYTES_PER_MB),
            },
          ],
        },
        ...(['export', 'voice', 'email'] as const).map((channel): SettingsCard => ({
          card: 'campaign',
          name: channel,
          rows: [
            { field: 'max_items', value: campaigns[channel].max_items },
            { field: 'submit_max', value: campaigns[channel].submit_max },
            { field: 'submit_window_seconds', value: campaigns[channel].submit_window_seconds },
            { field: 'max_active_per_org', value: campaigns[channel].max_active_per_org },
          ],
        })),
      ];
    }

    case 'integrations': {
      const { signals, storage } = settings.integrations;
      return [
        {
          card: 'signals',
          rows: [
            { field: 'configured', value: signals.configured },
            { field: 'base_url', value: signals.base_url },
            { field: 'auth_mode', value: signals.auth_mode },
            { field: 'item_network', value: signals.item_network },
            { field: 'acting_org_id', value: signals.acting_org_id },
          ],
        },
        {
          card: 'storage',
          rows: [
            { field: 'storage_provider', value: storage.provider },
            { field: 'storage_bucket', value: storage.bucket },
            { field: 'storage_region', value: storage.region },
          ],
        },
      ];
    }
  }
}
