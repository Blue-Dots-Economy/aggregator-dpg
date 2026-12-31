// The Settings views: the cards, the attribute tables and the Verification tabs.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(
    async () => (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  ),
}));

import { SettingsCards } from '@/components/console/settings/SettingsCards';
import { ProfileTypeAttributeView } from '@/components/console/settings/ProfileTypeAttributeView';
import { VerificationSettings } from '@/components/console/settings/VerificationSettings';
import type { AttributeConfig, ProfileAttribute, ProfileType } from '@/lib/profile-type-attributes';

type AnyProps = Record<string, unknown> & { children?: ReactNode };

/** True for a component written as an async function. */
function isAsyncComponent(type: unknown): type is (props: AnyProps) => Promise<ReactNode> {
  return typeof type === 'function' && type.constructor.name === 'AsyncFunction';
}

/** Awaits every async component in the tree, so the test renderer gets plain elements. */
async function resolved(node: ReactNode): Promise<ReactNode> {
  if (Array.isArray(node)) return Promise.all(node.map((child) => resolved(child)));
  if (!isValidElement<AnyProps>(node)) return node;
  if (isAsyncComponent(node.type)) return resolved(await node.type(node.props));
  const children = await Promise.all(
    Children.toArray(node.props.children).map((child) => resolved(child)),
  );
  return children.length > 0 ? cloneElement(node, undefined, ...children) : node;
}

async function renderResolved(element: ReactElement): Promise<void> {
  render(<>{await resolved(element)}</>);
}

const attribute = (key: string, over: Partial<ProfileAttribute> = {}): ProfileAttribute => ({
  key,
  label: `Label ${key}`,
  type: 'text',
  list: false,
  required: false,
  private: false,
  conditional: false,
  allowedValues: [],
  rules: [],
  ...over,
});

const NO_CONFIG: AttributeConfig = {
  configured: false,
  enabled: false,
  level: null,
  bulkUploadConfirmation: null,
  required: [],
  optional: [],
};

const seeker: ProfileType = {
  domain: 'seeker',
  label: 'Seekers',
  verification: {
    configured: true,
    enabled: true,
    level: 'verification',
    bulkUploadConfirmation: 'mandatory',
    required: ['name', 'location', 'phone'],
    optional: [],
  },
  itemTypes: [
    {
      itemType: 'seeker_profile',
      title: 'Seeker Profile',
      isDefault: true,
      sections: [
        {
          title: 'Personal Details',
          attributes: [
            attribute('name', { required: true, private: true }),
            attribute('phone', { private: true, rules: [{ rule: 'pattern', value: '^\\d+$' }] }),
            attribute('location', { description: 'Where the person lives' }),
            attribute('age', {
              type: 'integer',
              rules: [
                { rule: 'min', value: '14' },
                { rule: 'max', value: '65' },
              ],
            }),
          ],
        },
        {
          title: null,
          attributes: [
            attribute('skills', {
              type: 'made_up',
              list: true,
              conditional: true,
              allowedValues: ['a', 'b', 'c', 'd', 'e', 'f'],
              rules: [
                { rule: 'min_items', value: '1' },
                { rule: 'max_items', value: '3' },
              ],
            }),
          ],
        },
      ],
    },
  ],
};

const provider: ProfileType = {
  domain: 'provider',
  label: 'Providers',
  verification: { ...NO_CONFIG, configured: true },
  itemTypes: [
    {
      itemType: 'job',
      title: null,
      isDefault: true,
      sections: [{ title: 'Job', attributes: [attribute('jobProviderName')] }],
    },
    { itemType: 'internship', title: 'Internship', isDefault: false, sections: [] },
  ],
};

describe('SettingsCards', () => {
  it('shows each card with its values and places the extra content after its card', async () => {
    await renderResolved(
      <SettingsCards
        intro="What this page covers"
        incomplete={false}
        after={{ card: 'identity', content: <p>after identity</p> }}
        cards={[
          {
            card: 'identity',
            name: 'voice_or_form',
            rows: [
              { field: 'on', value: true },
              { field: 'off', value: false },
              { field: 'count', value: 3 },
              { field: 'empty', value: '' },
              { field: 'list', value: ['en', 'hi'] },
              { field: 'none', value: [] },
            ],
          },
          { card: 'made_up', name: 'Already Titled', rows: [{ field: 'name', value: 'x' }] },
        ]}
      />,
    );
    expect(screen.getByText('What this page covers')).toBeInTheDocument();
    expect(screen.getByText(/settings\.cards\.identity.*Voice or Form/)).toBeInTheDocument();
    expect(screen.getByText(/settings\.cards\.made_up.*Already Titled/)).toBeInTheDocument();
    expect(screen.getByText('settings.yes')).toBeInTheDocument();
    expect(screen.getByText('settings.no')).toBeInTheDocument();
    expect(screen.getByText('3')).toBeInTheDocument();
    expect(screen.getByText('en, hi')).toBeInTheDocument();
    expect(screen.getAllByText('settings.not_set')).toHaveLength(2);
    expect(screen.getByText('after identity')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('says so when nothing could be read, and still shows the extra content', async () => {
    await renderResolved(
      <SettingsCards
        intro="Intro"
        incomplete
        cards={[]}
        after={{ card: 'identity', content: <p>extra</p> }}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('settings.unavailable');
    expect(screen.getByText('extra')).toBeInTheDocument();
  });

  it('says some values are missing when a part of the read failed', async () => {
    await renderResolved(
      <SettingsCards
        intro="Intro"
        incomplete
        cards={[{ card: 'brand', rows: [{ field: 'name', value: null }] }]}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('settings.partly_unavailable');
  });
});

describe('ProfileTypeAttributeView', () => {
  it('shows every column, the counts, rules, tags and the allowed values', async () => {
    await renderResolved(
      <ProfileTypeAttributeView profileType={seeker} item={undefined} path="/p" keep={{}} />,
    );
    expect(screen.getByText('Seeker Profile')).toBeInTheDocument();
    expect(screen.getByText(/count_total.*5/)).toBeInTheDocument();
    expect(screen.getByText('Personal Details')).toBeInTheDocument();
    expect(screen.getByText('settings.attributes.other_section')).toBeInTheDocument();
    expect(screen.getByText('Where the person lives')).toBeInTheDocument();
    expect(screen.getByText('settings.attributes.required')).toBeInTheDocument();
    expect(screen.getAllByText('settings.attributes.private')).toHaveLength(2);
    expect(screen.getByText('settings.attributes.conditional')).toBeInTheDocument();
    expect(screen.getByText(/rules\.range.*14.*65/)).toBeInTheDocument();
    expect(screen.getByText('settings.attributes.rules.pattern')).toBeInTheDocument();
    expect(screen.getByText(/rules\.items_range.*1.*3/)).toBeInTheDocument();
    expect(screen.getByText('a, b, c, d')).toBeInTheDocument();
    expect(screen.getByText(/more_values.*2/)).toBeInTheDocument();
    expect(screen.getByText(/list_of.*types\.other/)).toBeInTheDocument();
    expect(screen.queryByRole('navigation')).not.toBeInTheDocument();
  });

  it('offers the item types when there are several, and says when one has no attributes', async () => {
    await renderResolved(
      <ProfileTypeAttributeView
        profileType={provider}
        item="internship"
        path="/p"
        keep={{ type: 'provider' }}
      />,
    );
    const tabs = within(screen.getByRole('navigation'));
    expect(tabs.getByRole('link', { name: 'job' })).toHaveAttribute(
      'href',
      '/p?type=provider&item=job',
    );
    expect(tabs.getByRole('link', { name: 'Internship' })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByText('settings.attributes.none')).toBeInTheDocument();
  });

  it('says the attributes are unavailable without a profile type', async () => {
    await renderResolved(
      <ProfileTypeAttributeView profileType={undefined} item={undefined} path="/p" keep={{}} />,
    );
    expect(screen.getByText('settings.attributes.unavailable')).toBeInTheDocument();
  });
});

describe('VerificationSettings', () => {
  const profileTypes = [seeker, provider];

  describe('Credential Providers tab', () => {
    const renderProviders = (providers: Parameters<typeof VerificationSettings>[0]['providers']) =>
      renderResolved(
        <VerificationSettings
          tab="providers"
          profileTypes={profileTypes}
          type={undefined}
          item={undefined}
          providers={providers}
        />,
      );
    const card = (key: string) => {
      const section = screen.getByRole('heading', { name: key }).closest('section');
      if (!section) throw new Error(`no card for ${key}`);
      return within(section);
    };
    const USE = 'settings.verification.providers.uses';
    const STATE = 'settings.verification.providers.state';

    it('shows one card per provider with what it is enabled for', async () => {
      await renderProviders([
        { key: 'ooru', verification: true, vc: true },
        { key: 'snap-kyc', verification: true, vc: false },
        { key: 'acme', verification: false, vc: true },
      ]);
      expect(screen.getByText('settings.read_only')).toBeInTheDocument();
      expect(screen.queryByText('settings.coming_soon')).not.toBeInTheDocument();
      expect(screen.getByText('settings.verification.providers.count {"count":3}')).toBeVisible();

      const valueOf = (key: string, use: string) => {
        const term = card(key).getByText(`${USE}.${use}`);
        return term.parentElement?.querySelector('dd')?.textContent;
      };
      expect(valueOf('ooru', 'verification')).toBe(`${STATE}.on`);
      expect(valueOf('ooru', 'vc')).toBe(`${STATE}.on`);
      expect(valueOf('snap-kyc', 'verification')).toBe(`${STATE}.on`);
      expect(valueOf('snap-kyc', 'vc')).toBe(`${STATE}.off`);
      expect(valueOf('acme', 'verification')).toBe(`${STATE}.off`);
      expect(valueOf('acme', 'vc')).toBe(`${STATE}.on`);
    });

    it('says so when the instance has no providers', async () => {
      await renderProviders([]);
      expect(screen.getByText('settings.verification.providers.none_title')).toBeInTheDocument();
      expect(screen.getByText('settings.verification.providers.none_body')).toBeInTheDocument();
    });

    it.each([[null], [undefined]])('says the list is not available for %s', async (providers) => {
      await renderProviders(providers);
      expect(screen.getByText('settings.verification.providers.unavailable')).toBeInTheDocument();
      expect(
        screen.queryByText('settings.verification.providers.none_title'),
      ).not.toBeInTheDocument();
    });

    it('shows no profile type tabs', async () => {
      await renderProviders([{ key: 'ooru', verification: true, vc: true }]);
      expect(screen.queryByText(seeker.label)).not.toBeInTheDocument();
    });
  });

  it('shows an enabled config with only its attributes, all required', async () => {
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={profileTypes}
        type="seeker"
        item={undefined}
      />,
    );
    expect(screen.getByText('settings.verification.status.on')).toBeInTheDocument();
    expect(screen.getByText('verification')).toBeInTheDocument();
    expect(screen.getByText('mandatory')).toBeInTheDocument();
    expect(screen.getByText(/of_total.*"count":3.*"total":5/)).toBeInTheDocument();
    expect(screen.getByText(/of_included.*"count":3.*"total":3/)).toBeInTheDocument();
    expect(screen.getAllByText('settings.verification.required')).toHaveLength(3);
    expect(screen.queryByText('settings.verification.optional')).not.toBeInTheDocument();
    expect(screen.getByText('Label name')).toBeInTheDocument();
    expect(screen.queryByText('Label age')).not.toBeInTheDocument();
    expect(screen.queryByText('Seeker Profile')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('shows a config that is off, its optional attributes, and keys the schema lacks', async () => {
    const off: ProfileType = {
      ...seeker,
      verification: {
        ...seeker.verification,
        enabled: false,
        level: null,
        required: ['name', 'gone'],
        optional: ['age'],
      },
    };
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={[off]}
        type={undefined}
        item={undefined}
      />,
    );
    expect(screen.getByText('settings.verification.status.off')).toBeInTheDocument();
    expect(screen.getByText('settings.verification.optional')).toBeInTheDocument();
    expect(screen.getByRole('status')).toHaveTextContent('gone');
    expect(screen.getAllByRole('navigation')).toHaveLength(1);
  });

  it('shows a config that lists no attributes with its status, not as "No config"', async () => {
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={profileTypes}
        type="provider"
        item={undefined}
      />,
    );
    expect(screen.getByText('settings.verification.status.off')).toBeInTheDocument();
    expect(screen.getByText(/of_total.*"count":0.*"total":1/)).toBeInTheDocument();
    expect(screen.getByText('settings.verification.no_attributes')).toBeInTheDocument();
    expect(screen.queryByText(/no_config/)).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows only the unknown attributes notice when none of the config attributes exist', async () => {
    const stale: ProfileType = {
      ...provider,
      verification: { ...provider.verification, required: ['gone'], optional: ['old'] },
    };
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={[stale]}
        type={undefined}
        item={undefined}
      />,
    );
    expect(screen.getByRole('status')).toHaveTextContent('gone, old');
    expect(screen.queryByText('settings.verification.no_attributes')).not.toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('shows "No Verification Config" when the file has no block for the profile type', async () => {
    const bare: ProfileType = { ...provider, verification: NO_CONFIG };
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={[bare]}
        type={undefined}
        item={undefined}
      />,
    );
    expect(screen.getByText(/no_config\.verification .*Providers/)).toBeInTheDocument();
    expect(
      screen.getByText('settings.verification.no_config.verification_body'),
    ).toBeInTheDocument();
  });

  it('says the profile types are unavailable when the read failed', async () => {
    await renderResolved(
      <VerificationSettings
        tab="verification"
        profileTypes={null}
        type={undefined}
        item={undefined}
      />,
    );
    expect(screen.getByText('settings.attributes.unavailable')).toBeInTheDocument();
  });
});
