// The VC Config tab of the Verification settings: no config, a config, retired configs, a failed read.

import { describe, it, expect, vi } from 'vitest';
import { render, screen, within } from '@testing-library/react';
import { Children, cloneElement, isValidElement, type ReactElement, type ReactNode } from 'react';

vi.mock('next-intl/server', () => ({
  getTranslations: vi.fn(
    async () => (key: string, values?: Record<string, unknown>) =>
      values ? `${key} ${JSON.stringify(values)}` : key,
  ),
  getFormatter: vi.fn(async () => ({
    dateTime: (date: Date) => `date:${date.toISOString().slice(0, 10)}`,
  })),
}));
vi.mock('@/components/console/settings/VcConfigRetire', () => ({
  VcConfigRetire: (props: { configId: string; version: number; profileTypeLabel: string }) => (
    <button type="button">{`retire ${props.configId} v${props.version} ${props.profileTypeLabel}`}</button>
  ),
}));

import { VerificationSettings } from '@/components/console/settings/VerificationSettings';
import type { ProfileAttribute, ProfileType } from '@/lib/profile-type-attributes';
import type { VerificationConfig } from '@/lib/verification-configs';
import type { VcTabConfigs } from '@/lib/verification-configs.server';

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

const seeker: ProfileType = {
  domain: 'seeker',
  label: 'Seekers',
  verification: {
    configured: true,
    enabled: true,
    level: 'vc',
    bulkUploadConfirmation: null,
    required: ['age'],
    optional: [],
  },
  itemTypes: [
    {
      itemType: 'profile_1.0',
      title: 'Seeker Profile',
      isDefault: true,
      sections: [
        {
          title: 'Personal Details',
          attributes: [attribute('name'), attribute('phone'), attribute('location')],
        },
        { title: null, attributes: [attribute('age')] },
      ],
    },
  ],
};

const ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a';
const OLD_ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3b';

const config: VerificationConfig = {
  id: ID,
  profileType: 'seeker',
  schemaVersion: 'profile_1.0',
  name: 'Seeker credential',
  description: 'Details in the credential.',
  attributes: [
    { key: 'name', required: true },
    { key: 'phone', required: true },
    { key: 'location', required: false },
  ],
  credentialProvider: 'ooru',
  credentialTemplate: 'seeker-v1',
  status: 'active',
  unknownKeys: [],
  version: 3,
  updatedAt: '2026-12-30T10:15:00Z',
  retiredAt: null,
};

const old: VerificationConfig = {
  ...config,
  id: OLD_ID,
  name: 'Old credential',
  status: 'retired',
  retiredAt: '2026-12-29T10:00:00Z',
};

const renderTab = (
  vcConfigs: (Pick<VcTabConfigs, 'active' | 'retired'> & Partial<VcTabConfigs>) | null,
  profileType: ProfileType = seeker,
) =>
  renderResolved(
    <VerificationSettings
      tab="vc"
      profileTypes={[profileType]}
      type="seeker"
      item="profile_1.0"
      vcConfigs={vcConfigs ? { copySources: [], ...vcConfigs } : null}
    />,
  );

/** The seeker profile type with a second, titled schema version. */
const twoVersions: ProfileType = {
  ...seeker,
  itemTypes: [
    ...seeker.itemTypes,
    {
      itemType: 'profile_2.0',
      title: 'Seeker Profile 2',
      isDefault: false,
      sections: [{ title: 'Personal Details', attributes: [attribute('name')] }],
    },
  ],
};

/** The width of each column of a table, from its `colgroup`. */
const columnWidths = (table: HTMLElement | undefined) =>
  [...(table?.querySelectorAll('col') ?? [])].map((col) => col.style.width);

const EDITOR = '/console/settings/verification/vc/edit?type=seeker&item=profile_1.0';

describe('VC Config tab', () => {
  it('shows "No VC Config" with a link to create one, whatever the verification level', async () => {
    await renderTab({ active: null, retired: [] });
    expect(screen.getByText(/no_config\.vc .*Seekers/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'settings.vc_config.create' })).toHaveAttribute(
      'href',
      EDITOR,
    );
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.vc_config.retired.title')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.read_only')).not.toBeInTheDocument();
  });

  it('shows the config with its summary, its actions and only its attributes', async () => {
    await renderTab({ active: config, retired: [] });
    expect(screen.getByText('Seeker credential')).toBeInTheDocument();
    expect(screen.getByText('Details in the credential.')).toBeInTheDocument();
    expect(screen.getByText('ooru')).toBeInTheDocument();
    expect(screen.getByText('seeker-v1')).toBeInTheDocument();
    expect(screen.getByText(/of_total.*"count":3.*"total":4/)).toBeInTheDocument();
    expect(screen.getByText(/of_included.*"count":2.*"total":3/)).toBeInTheDocument();
    expect(screen.getByText('date:2026-12-30')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'settings.vc_config.edit' })).toHaveAttribute(
      'href',
      `${EDITOR}&config=${ID}`,
    );
    expect(screen.getByRole('button', { name: `retire ${ID} v3 Seekers` })).toBeInTheDocument();
    expect(screen.getByText('settings.verification.columns.vc.required')).toBeInTheDocument();
    expect(screen.getAllByText('settings.verification.required')).toHaveLength(2);
    expect(screen.getAllByText('settings.verification.optional')).toHaveLength(1);
    expect(screen.getByText('Label location')).toBeInTheDocument();
    expect(screen.queryByText('Label age')).not.toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('leaves out the provider and the template when the config has none', async () => {
    await renderTab({
      active: { ...config, credentialProvider: null, credentialTemplate: null, description: null },
      retired: [],
    });
    expect(screen.queryByText('settings.vc_config.fields.provider')).not.toBeInTheDocument();
    expect(screen.queryByText('settings.vc_config.fields.template')).not.toBeInTheDocument();
  });

  it('names the config keys the schema does not have', async () => {
    await renderTab({ active: { ...config, unknownKeys: ['gone', 'old'] }, retired: [] });
    expect(screen.getByRole('status')).toHaveTextContent('gone, old');
  });

  it('lists the retired configs under the active one, without a copy link', async () => {
    await renderTab({ active: config, retired: [old] });
    const list = screen.getByRole('list', { name: 'settings.vc_config.retired.title' });
    expect(within(list).getByText('Old credential')).toBeInTheDocument();
    expect(within(list).getByText(/retired_on.*date:2026-12-29/)).toBeInTheDocument();
    expect(within(list).queryByRole('link')).not.toBeInTheDocument();
  });

  it('offers to copy a retired config while the scope has no active one', async () => {
    await renderTab({ active: null, retired: [old] });
    const list = screen.getByRole('list', { name: 'settings.vc_config.retired.title' });
    expect(within(list).getByRole('link')).toHaveAttribute('href', `${EDITOR}&copy=${OLD_ID}`);
  });

  it('offers to copy the config of another schema version while the scope has none', async () => {
    const other: VerificationConfig = { ...config, id: OLD_ID, schemaVersion: 'profile_2.0' };
    await renderTab({ active: null, retired: [], copySources: [other] }, twoVersions);
    expect(
      screen.getByRole('link', { name: /copy_from .*"schemaVersion":"Seeker Profile 2"/ }),
    ).toHaveAttribute('href', `${EDITOR}&copy=${OLD_ID}`);
  });

  it('names the schema version by its id when the profile type no longer has it', async () => {
    const other: VerificationConfig = { ...config, id: OLD_ID, schemaVersion: 'profile_0.9' };
    await renderTab({ active: null, retired: [], copySources: [other] }, twoVersions);
    expect(
      screen.getByRole('link', { name: /copy_from .*"schemaVersion":"profile_0.9"/ }),
    ).toBeInTheDocument();
  });

  it('shows no copy link without a config in another schema version, or with an active config', async () => {
    await renderTab({ active: null, retired: [] }, twoVersions);
    expect(screen.queryByRole('link', { name: /copy_from/ })).not.toBeInTheDocument();
  });

  it('gives every section of the attribute table the same column widths', async () => {
    await renderTab({
      active: { ...config, attributes: [...config.attributes, { key: 'age', required: false }] },
      retired: [],
    });
    const [first, second] = screen.getAllByRole('table');
    expect(first).toBeDefined();
    expect(second).toBeDefined();
    const widths = columnWidths(first);
    expect(widths).toHaveLength(5);
    expect(new Set(widths).has('')).toBe(false);
    expect(columnWidths(second)).toEqual(widths);
    expect(first).toHaveClass('table-fixed');
    expect(second).toHaveClass('table-fixed');
  });

  describe('schema version selector', () => {
    const selector = () =>
      screen.queryByRole('navigation', { name: 'settings.attributes.item_type_label' });
    const TAB = '/console/settings/verification?tab=vc&type=seeker';

    it('shows above the "No VC Config" card, with the shown version marked', async () => {
      await renderTab({ active: null, retired: [] }, twoVersions);
      const nav = screen.getByRole('navigation', { name: 'settings.attributes.item_type_label' });
      const links = within(nav).getAllByRole('link');
      expect(links.map((link) => [link.textContent, link.getAttribute('href')])).toEqual([
        ['Seeker Profile', `${TAB}&item=profile_1.0`],
        ['Seeker Profile 2', `${TAB}&item=profile_2.0`],
      ]);
      expect(links[0]).toHaveAttribute('aria-current', 'page');
      expect(links[1]).not.toHaveAttribute('aria-current');
      expect(screen.getByText(/no_config\.vc .*Seekers/)).toBeInTheDocument();
    });

    it('shows once when the version has an active config', async () => {
      await renderTab({ active: config, retired: [] }, twoVersions);
      expect(
        screen.getAllByRole('navigation', { name: 'settings.attributes.item_type_label' }),
      ).toHaveLength(1);
      expect(screen.getAllByRole('table').length).toBeGreaterThan(0);
    });

    it('shows when the configs could not be read, so another version can be opened', async () => {
      await renderTab(null, twoVersions);
      expect(selector()).not.toBeNull();
    });

    it('does not show for a profile type with one schema version', async () => {
      await renderTab({ active: null, retired: [] });
      expect(selector()).toBeNull();
      await renderTab({ active: config, retired: [] });
      expect(selector()).toBeNull();
    });
  });

  it('says the config is not available when the read failed', async () => {
    await renderTab(null);
    expect(screen.getByText('settings.vc_config.unavailable')).toBeInTheDocument();
    expect(screen.queryByText(/no_config/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole('link', { name: 'settings.vc_config.create' }),
    ).not.toBeInTheDocument();
  });

  it('says the profile types are unavailable when their read failed', async () => {
    await renderResolved(
      <VerificationSettings
        tab="vc"
        profileTypes={null}
        type={undefined}
        item={undefined}
        vcConfigs={null}
      />,
    );
    expect(screen.getByText('settings.attributes.unavailable')).toBeInTheDocument();
  });
});
