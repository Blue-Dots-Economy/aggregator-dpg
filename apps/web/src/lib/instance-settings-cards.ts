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

/** A configuration read a value comes from. */
type SettingsSource = keyof SettingsData;

/** A row with the read its value comes from, when that differs from its card's. */
interface SourcedRow extends SettingsRow {
  from?: SettingsSource;
}

/** A card with the read its rows come from; none for values held by the web app. */
interface SourcedCard extends Omit<SettingsCard, 'rows'> {
  from?: SettingsSource;
  rows: SourcedRow[];
}

/**
 * One card of a Settings page.
 *
 * `card` is the key under `console.settings.cards`. `name` is set when the
 * same card repeats, once per profile type or campaign channel. `id` is the
 * profile type's domain id on a profile type card.
 */
export interface SettingsCard {
  card: string;
  name?: string;
  id?: string | undefined;
  rows: SettingsRow[];
}

const BYTES_PER_MB = 1024 * 1024;
const MS_PER_HOUR = 60 * 60 * 1000;
/** Megabytes are shown to one decimal place, so 7.5 MB does not read as 8. */
const MB_DECIMAL_FACTOR = 10;

/** A byte count in megabytes, to one decimal place; not set stays not set. */
function megabytes(bytes: number | null | undefined): number | undefined {
  return typeof bytes === 'number'
    ? Math.round((bytes / BYTES_PER_MB) * MB_DECIMAL_FACTOR) / MB_DECIMAL_FACTOR
    : undefined;
}

/** A millisecond count in whole hours; not set stays not set. */
function hours(ms: number | null | undefined): number | undefined {
  return typeof ms === 'number' ? Math.round(ms / MS_PER_HOUR) : undefined;
}

/** Joins the parts that are set, so a missing part leaves no gap. */
function joined(...parts: readonly (string | null | undefined)[]): string {
  return parts.filter((part) => typeof part === 'string' && part !== '').join(' ');
}

/** True when the value has nothing to show. */
function isEmpty(value: SettingValue): boolean {
  if (value === null || value === undefined || value === '') return true;
  return typeof value === 'object' && value.length === 0;
}

/** Bucket labels as "key: label" entries. */
function bucketList(buckets: Record<string, string> | null | undefined): string[] {
  return Object.entries(buckets ?? {}).map(([key, label]) => `${key}: ${label}`);
}

/**
 * Builds the cards of one Settings tab.
 *
 * A row whose read failed is left out, so a value that could not be loaded
 * never looks like a value that is not set. A card with no value to show is
 * left out too. A missing value from a read that worked stays, shown as not set.
 *
 * @param section - The tab.
 * @param data - The configuration reads; a failed read is `null`.
 * @param languages - The enabled interface languages.
 * @returns The tab's cards, in display order.
 */
export function settingsCards(
  section: SettingsSection,
  data: SettingsData,
  languages: readonly string[],
): SettingsCard[] {
  return allCards(section, data, languages)
    .map(({ from, rows, ...card }): SettingsCard => ({
      ...card,
      rows: rows
        .filter((row) => !failed(data, row.from ?? from))
        .map(({ field, value }) => ({ field, value })),
    }))
    .filter((card) => card.rows.some((row) => !isEmpty(row.value)));
}

/**
 * Says whether a tab is missing values because a read it uses failed.
 *
 * @param section - The tab.
 * @param data - The configuration reads; a failed read is `null`.
 * @returns True when a read this tab shows values from failed.
 */
export function sectionIncomplete(section: SettingsSection, data: SettingsData): boolean {
  return SECTION_SOURCES[section].some((source) => data[source] === null);
}

/** True when the value's read failed. */
function failed(data: SettingsData, source: SettingsSource | undefined): boolean {
  return source !== undefined && data[source] === null;
}

/** The reads each tab shows values from. */
const SECTION_SOURCES: Readonly<Record<SettingsSection, readonly SettingsSource[]>> = {
  instance: ['config', 'settings'],
  'profile-types': ['config', 'settings'],
  onboarding: ['config', 'settings'],
  organisations: ['hierarchy', 'config', 'settings'],
  communication: ['settings'],
  integrations: ['settings'],
};

/** Every card of one tab, empty ones included. */
function allCards(
  section: SettingsSection,
  { settings, config, hierarchy }: SettingsData,
  languages: readonly string[],
): SourcedCard[] {
  switch (section) {
    case 'instance':
      return [
        {
          card: 'identity',
          from: 'config',
          rows: [
            { field: 'instance_name', value: config?.aggregator?.name },
            { field: 'legal_name', value: config?.aggregator?.legal_name },
            { field: 'contact_email', value: config?.aggregator?.contact_email },
            { field: 'network_id', value: config?.network?.id },
            { field: 'network_name', value: config?.network?.display_name },
            { field: 'description', from: 'settings', value: settings?.instance?.description },
          ],
        },
        {
          card: 'brand',
          from: 'config',
          rows: [
            { field: 'short_name', value: config?.brand?.short_name },
            { field: 'long_name', value: config?.brand?.long_name },
            { field: 'tagline', value: config?.brand?.tagline },
            { field: 'url_slug', value: config?.brand?.url_slug },
            { field: 'primary_color', value: config?.brand?.primary_color },
            { field: 'accent_color', value: config?.brand?.accent_color },
            {
              field: 'attribution',
              value: (config?.brand?.attribution ?? []).map((a) => joined(a.label, a.name)),
            },
          ],
        },
        { card: 'languages', rows: [{ field: 'enabled_languages', value: languages }] },
      ];

    case 'profile-types':
      return [
        ...(config?.domains ?? []).map((d): SourcedCard => {
          const identity = (settings?.profile_types ?? []).find(
            (p) => p.domain === d.id,
          )?.identity_fields;
          return {
            card: 'profile_type',
            from: 'config',
            id: d.id ?? undefined,
            name: d.plural_label ?? d.id ?? '',
            rows: [
              { field: 'domain_id', value: d.id },
              { field: 'singular_label', value: d.singular_label },
              { field: 'plural_label', value: d.plural_label },
              { field: 'item_type', value: d.item_type },
              { field: 'name_field', from: 'settings', value: identity?.name },
              { field: 'phone_field', from: 'settings', value: identity?.phone },
              { field: 'email_field', from: 'settings', value: identity?.email },
              { field: 'guardian_consent_required', value: d.guardian_consent_required },
              { field: 'go_live_required', value: d.go_live_required },
              { field: 'verification_enabled', value: d.verification?.enabled },
            ],
          };
        }),
        {
          card: 'dashboard_buckets',
          from: 'config',
          rows: [
            { field: 'by_status', value: bucketList(config?.dashboardBuckets?.by_status) },
            {
              field: 'by_initiated_action_status',
              value: bucketList(config?.dashboardBuckets?.by_initiated_action_status),
            },
            {
              field: 'by_received_action_status',
              value: bucketList(config?.dashboardBuckets?.by_received_action_status),
            },
          ],
        },
      ];

    case 'onboarding':
      return [
        {
          card: 'bulk_upload',
          from: 'settings',
          rows: [
            {
              field: 'bulk_max_mb',
              from: 'config',
              value: megabytes(config?.bulk_upload_max_bytes),
            },
            { field: 'csv_array_delimiter', value: settings?.onboarding?.csv_array_delimiter },
            { field: 'presume_consent', value: settings?.onboarding?.presume_consent },
          ],
        },
        ...Object.entries(config?.registration_modes ?? {}).map(([key, mode]): SourcedCard => ({
          card: 'registration_mode',
          from: 'config',
          name: key,
          rows: [
            { field: 'submission_shape', value: mode?.submission_shape },
            { field: 'signals_cta', value: mode?.signals_cta },
          ],
        })),
        {
          card: 'public_registration',
          from: 'settings',
          rows: [
            { field: 'submit_max', value: settings?.onboarding?.public_submit_rate?.max },
            {
              field: 'submit_window_seconds',
              value: settings?.onboarding?.public_submit_rate?.window_seconds,
            },
            {
              field: 'signals_ui_urls',
              from: 'config',
              value: Object.entries(config?.signals_ui_urls ?? {}).map(
                ([domain, url]) => `${domain}: ${url}`,
              ),
            },
          ],
        },
        {
          card: 'invites',
          from: 'settings',
          rows: [
            { field: 'invite_max_recipients', value: settings?.onboarding?.invite_max_recipients },
            {
              field: 'pending_kept_hours',
              value: hours(settings?.onboarding?.registration_pending_kept_ms),
            },
          ],
        },
        {
          card: 'phone_numbers',
          from: 'settings',
          rows: [
            {
              field: 'phone_countries',
              value: (settings?.onboarding?.phone_countries ?? []).map((c) =>
                joined(c.country, c.code),
              ),
            },
          ],
        },
      ];

    case 'organisations':
      return [
        {
          card: 'hierarchy',
          from: 'hierarchy',
          rows: [
            { field: 'max_depth', value: hierarchy?.limits?.max_depth },
            { field: 'max_children', value: hierarchy?.limits?.max_children },
            { field: 'max_total_orgs', value: hierarchy?.limits?.max_total_orgs },
            { field: 'total_orgs', value: hierarchy?.total_orgs },
          ],
        },
        {
          card: 'roles',
          from: 'config',
          rows: [
            { field: 'invite_role_label', value: config?.organisation?.invite_role_label },
            { field: 'custom_roles', value: config?.features?.custom_roles },
            { field: 'owner_self_add', value: config?.features?.owner_self_add },
          ],
        },
        {
          card: 'access_control',
          from: 'settings',
          rows: [{ field: 'rbac_mode', value: settings?.access?.rbac_mode }],
        },
        {
          card: 'network_admin',
          from: 'settings',
          rows: [{ field: 'network_admin_email', value: settings?.access?.network_admin_email }],
        },
      ];

    case 'communication': {
      const support = settings?.communication?.support;
      const campaigns = settings?.communication?.campaigns;
      return [
        {
          card: 'support',
          from: 'settings',
          rows: [
            { field: 'support_enabled', value: support?.enabled },
            { field: 'support_email', value: support?.email },
            { field: 'attachment_max_files', value: support?.attachment_max_files },
            {
              field: 'attachment_max_mb',
              value: megabytes(support?.attachment_max_total_bytes),
            },
          ],
        },
        ...(['export', 'voice', 'email'] as const).map((channel): SourcedCard => ({
          card: 'campaign',
          from: 'settings',
          name: channel,
          rows: [
            { field: 'max_items', value: campaigns?.[channel]?.max_items },
            { field: 'submit_max', value: campaigns?.[channel]?.submit_max },
            { field: 'submit_window_seconds', value: campaigns?.[channel]?.submit_window_seconds },
            { field: 'max_active_per_org', value: campaigns?.[channel]?.max_active_per_org },
          ],
        })),
      ];
    }

    case 'integrations': {
      const signals = settings?.integrations?.signals;
      const storage = settings?.integrations?.storage;
      return [
        {
          card: 'signals',
          from: 'settings',
          rows: [
            { field: 'configured', value: signals?.configured },
            { field: 'base_url', value: signals?.base_url },
            { field: 'auth_mode', value: signals?.auth_mode },
            { field: 'item_network', value: signals?.item_network },
            { field: 'acting_org_id', value: signals?.acting_org_id },
          ],
        },
        {
          card: 'storage',
          from: 'settings',
          rows: [
            { field: 'storage_provider', value: storage?.provider },
            { field: 'storage_bucket', value: storage?.bucket },
            { field: 'storage_region', value: storage?.region },
          ],
        },
      ];
    }
  }
}
