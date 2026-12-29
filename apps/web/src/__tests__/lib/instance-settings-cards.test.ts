// The cards each Settings page shows, built from the three configuration reads.

import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/console-actor', () => ({ getConsoleActor: vi.fn() }));
vi.mock('@/lib/console-api.server', () => ({ consoleRead: vi.fn() }));

import { settingsCards } from '@/lib/instance-settings-cards';
import { SETTINGS_SECTIONS, type SettingsData } from '@/lib/instance-settings.server';

const limits = { max_items: 500, submit_window_seconds: 60, submit_max: 5, max_active_per_org: 2 };

const data: SettingsData = {
  settings: {
    instance: {
      environment: 'development',
      description: null,
      portal_url: 'http://portal',
      public_link_base_url: 'http://links',
    },
    profile_types: [
      { domain: 'seeker', item_type: 'profile', identity_fields: { name: 'name', phone: 'phone' } },
    ],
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
});
