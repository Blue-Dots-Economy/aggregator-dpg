// The cards each Settings page shows, built from the three configuration reads.

import { describe, it, expect, vi } from 'vitest';

import type { z } from 'zod';

const bodies = vi.hoisted(() => new Map<string, unknown>());

vi.mock('@/lib/console-actor', () => ({
  getConsoleActor: vi.fn(async () => ({ ok: true, me: { kind: 'admin', is_network_admin: true } })),
}));
// Parses the stubbed body with the schema the caller passes, as the real read does.
vi.mock('@/lib/console-api.server', () => ({
  consoleReadOptional: vi.fn(async (path: string, schema: z.ZodType) => {
    if (!bodies.has(path)) return null;
    const parsed = schema.safeParse(bodies.get(path));
    return parsed.success ? parsed.data : null;
  }),
}));

import { settingsCards } from '@/lib/instance-settings-cards';
import {
  SETTINGS_SECTIONS,
  readSettingsData,
  type SettingsData,
} from '@/lib/instance-settings.server';

const limits = { max_items: 500, submit_window_seconds: 60, submit_max: 5, max_active_per_org: 2 };

const data: SettingsData = {
  settings: {
    instance: { description: null },
    profile_types: [{ domain: 'seeker', identity_fields: { name: 'name', phone: 'phone' } }],
    onboarding: {
      bulk_max_rows: 10000,
      presume_consent: false,
      csv_array_delimiter: '|',
      public_submit_rate: { window_seconds: 60, max: 20 },
      invite_max_recipients: 10,
      registration_pending_grace_ms: 7_200_000,
      phone_countries: [{ country: 'IN', code: '+91' }],
    },
    access: { rbac_mode: 'log', admin_emails: ['na@net.org'] },
    communication: {
      support: {
        enabled: false,
        email: null,
        attachment_max_files: 3,
        attachment_max_total_bytes: 10 * 1024 * 1024,
      },
      campaigns: { export: limits, voice: limits, email: limits },
    },
    integrations: {
      signals: {
        configured: true,
        base_url: 'http://signals',
        auth_mode: 'bearer',
        item_network: 'blue_dot',
        acting_org_id: null,
      },
      storage: { provider: 's3', bucket: 'uploads', region: 'us-east-1' },
    },
  },
  config: {
    aggregator: { name: 'Blue Dots' },
    brand: { short_name: 'BD', long_name: 'Blue Dots Portal', url_slug: 'blue-dots' },
    network: { id: 'blue_dot' },
    domains: [
      {
        id: 'seeker',
        label: 'Seekers',
        plural_label: 'Seekers',
        singular_label: 'Seeker',
        item_type: 'profile',
      },
    ],
    registration_modes: { voice: { submission_shape: 'account_only', signals_cta: false } },
    bulk_upload_max_bytes: 5 * 1024 * 1024,
  },
  hierarchy: {
    network: { id: 'root', name: 'The Network' },
    limits: { max_depth: 1, max_children: null, max_total_orgs: 50 },
    total_orgs: 2,
  },
};

type Section = (typeof SETTINGS_SECTIONS)[number];

/** The value of one field on a page. */
function valueOf(section: Section, field: string) {
  return settingsCards(section, data, ['en'])
    .flatMap((c) => c.rows)
    .find((r) => r.field === field)?.value;
}

/** The names of a page's cards of one kind. */
function namesOf(section: Section, card: string) {
  return settingsCards(section, data, ['en'])
    .filter((c) => c.card === card)
    .map((c) => c.name);
}

describe('settingsCards', () => {
  it('gives every page at least one card with rows', () => {
    for (const section of SETTINGS_SECTIONS) {
      const cards = settingsCards(section, data, ['en']);
      expect(cards.length).toBeGreaterThan(0);
      expect(cards.every((c) => c.rows.length > 0)).toBe(true);
    }
  });

  it('names a card per profile type, registration mode and campaign channel', () => {
    expect(namesOf('profile-types', 'profile_type')).toEqual(['Seekers']);
    expect(namesOf('onboarding', 'registration_mode')).toEqual(['voice']);
    expect(namesOf('communication', 'campaign')).toEqual(['export', 'voice', 'email']);
  });

  it('joins the identity fields from the settings read to the domain', () => {
    expect(valueOf('profile-types', 'name_field')).toBe('name');
    expect(valueOf('profile-types', 'email_field')).toBeUndefined();
  });

  it('shows sizes in megabytes and the pending time in hours', () => {
    expect(valueOf('onboarding', 'bulk_max_mb')).toBe(5);
    expect(valueOf('onboarding', 'pending_grace_hours')).toBe(2);
    expect(valueOf('communication', 'attachment_max_mb')).toBe(10);
  });

  it('shows the enabled languages and the phone countries', () => {
    expect(valueOf('instance', 'enabled_languages')).toEqual(['en']);
    expect(valueOf('onboarding', 'phone_countries')).toEqual(['IN +91']);
  });

  it('builds every tab without failing when all three reads failed', () => {
    const none: SettingsData = { settings: null, config: null, hierarchy: null };
    for (const section of SETTINGS_SECTIONS) {
      const cards = settingsCards(section, none, []);
      expect(cards).toEqual([]);
    }
    expect(settingsCards('instance', none, ['en']).map((c) => c.card)).toEqual(['languages']);
  });

  it('leaves out a card whose group is missing and keeps the others', () => {
    const partial: SettingsData = {
      ...data,
      settings: { ...data.settings, integrations: { storage: { provider: 's3' } } },
    };
    const cards = settingsCards('integrations', partial, ['en']);
    expect(cards.map((c) => c.card)).toEqual(['storage']);
    expect(cards[0]?.rows.find((r) => r.field === 'storage_bucket')?.value).toBeUndefined();
  });

  it('shows a missing number as not set, never as NaN', () => {
    const partial: SettingsData = {
      ...data,
      settings: { ...data.settings, onboarding: { invite_max_recipients: 10 } },
      config: { ...data.config, bulk_upload_max_bytes: null },
    };
    const rows = settingsCards('onboarding', partial, ['en']).flatMap((c) => c.rows);
    expect(rows.find((r) => r.field === 'pending_grace_hours')?.value).toBeUndefined();
    expect(rows.find((r) => r.field === 'bulk_max_mb')?.value).toBeUndefined();
    expect(rows.some((r) => typeof r.value === 'number' && Number.isNaN(r.value))).toBe(false);
  });
});

describe('readSettingsData', () => {
  it('gives null for a read that failed and keeps the others', async () => {
    bodies.clear();
    bodies.set('/v1/org/hierarchy', { limits: { max_depth: 3 }, total_orgs: 2 });
    const read = await readSettingsData();
    expect(read.settings).toBeNull();
    expect(read.config).toBeNull();
    expect(read.hierarchy).toEqual({ limits: { max_depth: 3 }, total_orgs: 2 });
  });

  it('accepts a body with missing, null and wrongly typed values', async () => {
    bodies.clear();
    bodies.set('/v1/instance/settings', {
      onboarding: { bulk_max_rows: 'many', phone_countries: 'IN', invite_max_recipients: 10 },
      access: null,
      communication: { support: 'off' },
    });
    bodies.set('/v1/aggregator-config', { domains: [{ id: 'seeker' }], brand: 7 });
    bodies.set('/v1/org/hierarchy', {});
    const read = await readSettingsData();
    expect(read.settings?.onboarding).toEqual({
      bulk_max_rows: undefined,
      phone_countries: [],
      invite_max_recipients: 10,
    });
    expect(read.settings?.access).toBeUndefined();
    expect(read.settings?.communication?.support).toBeUndefined();
    expect(read.config?.brand).toBeUndefined();
    for (const section of SETTINGS_SECTIONS) {
      expect(() => settingsCards(section, read, ['en'])).not.toThrow();
    }
    expect(settingsCards('profile-types', read, ['en'])[0]?.name).toBe('seeker');
  });
});
