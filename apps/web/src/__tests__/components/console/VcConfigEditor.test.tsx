// The VC config editor: the include / required checkboxes, the checks, and create, edit and copy.

import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '@/i18n/messages/en.json';
import { chooseOption } from '@/__tests__/test-utils';

const push = vi.fn();
const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ push, refresh }) }));

import { VcConfigEditor } from '@/components/console/settings/VcConfigEditor';
import type { ProfileAttribute, ProfileItemType } from '@/lib/profile-type-attributes';
import type { VerificationConfig } from '@/lib/verification-configs';

const copy = messages.console.settings.vc_config;
const ID = '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a';
const BFF = '/api/console/instance/verification/configs';
const TAB = '/console/settings/verification?tab=vc&type=seeker&item=profile_1.0';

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

const itemType: ProfileItemType = {
  itemType: 'profile_1.0',
  title: 'Seeker Profile',
  isDefault: true,
  sections: [
    { title: 'Personal', attributes: [attribute('name', { private: true }), attribute('phone')] },
    { title: null, attributes: [attribute('location'), attribute('age')] },
  ],
};

const config: VerificationConfig = {
  id: ID,
  profileType: 'seeker',
  schemaVersion: 'profile_1.0',
  name: 'Seeker credential',
  description: 'Details in the credential.',
  attributes: [
    { key: 'name', required: true },
    { key: 'location', required: false },
  ],
  credentialProvider: null,
  credentialTemplate: null,
  status: 'active',
  unknownKeys: [],
  version: 3,
  updatedAt: '2026-12-30T10:15:00Z',
  retiredAt: null,
};

interface EditorOptions {
  mode?: 'create' | 'edit' | 'copy';
  source?: VerificationConfig | null;
  providers?: readonly string[] | null;
}

function editor({ mode = 'create', source = null, providers = [] }: EditorOptions = {}) {
  return (
    <NextIntlClientProvider locale="en" messages={messages}>
      <VcConfigEditor
        profileType={{ id: 'seeker', label: 'Seekers' }}
        itemType={itemType}
        mode={mode}
        source={source}
        providers={providers}
      />
    </NextIntlClientProvider>
  );
}

const renderEditor = (options?: EditorOptions) => render(editor(options));

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const record = { config_id: ID, version: 4 };

const include = (key: string) => screen.getByRole('checkbox', { name: `Include Label ${key}` });
const required = (key: string) => screen.getByRole('checkbox', { name: `Require Label ${key}` });
const includeAll = (section: string) =>
  screen.getByRole('checkbox', { name: `Include all attributes in ${section}` });
const nameInput = () => screen.getByLabelText(copy.fields.name);
const save = () => screen.getByRole('button', { name: copy.editor.save });
const typeName = (value: string) => fireEvent.change(nameInput(), { target: { value } });

/** The one request the editor sent: its URL, method, headers and parsed body. */
function sent() {
  const calls = vi.mocked(global.fetch).mock.calls;
  expect(calls).toHaveLength(1);
  const [url, init] = calls[0] ?? [];
  const body: unknown = JSON.parse(typeof init?.body === 'string' ? init.body : 'null');
  return { url, method: init?.method, headers: init?.headers, body };
}

/** The table row of an attribute. */
function rowOf(key: string): HTMLElement {
  const row = screen.getByText(`Label ${key}`).closest('tr');
  if (!row) throw new Error(`no row for ${key}`);
  return row;
}

describe('<VcConfigEditor />', () => {
  const original = global.fetch;
  afterEach(() => {
    global.fetch = original;
    vi.clearAllMocks();
  });

  describe('attribute checkboxes', () => {
    it('lists the schema attributes by section, with a tag on a private one', () => {
      renderEditor();
      expect(screen.getByText('Personal')).toBeInTheDocument();
      expect(
        screen.getByText(messages.console.settings.attributes.other_section),
      ).toBeInTheDocument();
      const tag = messages.console.settings.attributes.private;
      expect(within(rowOf('name')).getByText(tag)).toBeInTheDocument();
      expect(within(rowOf('phone')).queryByText(tag)).not.toBeInTheDocument();
    });

    it('gives every section the same column widths', () => {
      renderEditor();
      const [first, second] = screen.getAllByRole('table');
      expect(first).toBeDefined();
      expect(second).toBeDefined();
      const widths = (table: HTMLElement | undefined) =>
        [...(table?.querySelectorAll('col') ?? [])].map((col) => col.style.width);
      expect(widths(first)).toHaveLength(5);
      expect(new Set(widths(first)).has('')).toBe(false);
      expect(widths(second)).toEqual(widths(first));
      expect(first).toHaveClass('table-fixed');
      expect(second).toHaveClass('table-fixed');
      expect(second?.style.minWidth).toBe(first?.style.minWidth);
      expect(first?.style.minWidth).not.toBe('');
    });

    it('enables "Required" only once "Include" is ticked', () => {
      renderEditor();
      expect(required('name')).toBeDisabled();
      fireEvent.click(include('name'));
      expect(include('name')).toBeChecked();
      expect(required('name')).toBeEnabled();
      fireEvent.click(required('name'));
      expect(required('name')).toBeChecked();
    });

    it('clears "Required" when "Include" is unticked', () => {
      renderEditor();
      fireEvent.click(include('name'));
      fireEvent.click(required('name'));
      fireEvent.click(include('name'));
      expect(required('name')).not.toBeChecked();
      expect(required('name')).toBeDisabled();
      fireEvent.click(include('name'));
      expect(required('name')).not.toBeChecked();
    });

    it('includes and removes a whole section, keeping the required marks of included rows', () => {
      renderEditor();
      fireEvent.click(include('name'));
      fireEvent.click(required('name'));
      expect(includeAll('Personal')).not.toBeChecked();
      fireEvent.click(includeAll('Personal'));
      expect(include('name')).toBeChecked();
      expect(include('phone')).toBeChecked();
      expect(required('name')).toBeChecked();
      expect(include('location')).not.toBeChecked();
      expect(includeAll('Personal')).toBeChecked();
      fireEvent.click(includeAll('Personal'));
      expect(include('name')).not.toBeChecked();
      expect(include('phone')).not.toBeChecked();
      expect(required('name')).not.toBeChecked();
    });

    it('counts the included and required attributes as they change', () => {
      renderEditor();
      expect(screen.getByText('0 of 4 included, 0 required')).toBeInTheDocument();
      fireEvent.click(include('name'));
      fireEvent.click(include('age'));
      fireEvent.click(required('age'));
      expect(screen.getByText('2 of 4 included, 1 required')).toBeInTheDocument();
    });
  });

  describe('credential provider fields', () => {
    it('hides them when the instance has no providers', () => {
      renderEditor();
      expect(screen.queryByLabelText(copy.fields.provider)).not.toBeInTheDocument();
      expect(screen.queryByLabelText(copy.fields.template)).not.toBeInTheDocument();
    });

    it('shows no notice while the provider list was read', () => {
      renderEditor();
      expect(screen.queryByText(copy.editor.providers_unavailable)).not.toBeInTheDocument();
    });

    describe('when the instance has no providers and the saved config names one', () => {
      const saved: VerificationConfig = {
        ...config,
        credentialProvider: 'ooru',
        credentialTemplate: 'seeker-v1',
      };

      it('shows the saved provider and template as text, with a note that they are kept', () => {
        renderEditor({ mode: 'edit', source: saved, providers: [] });
        expect(screen.queryByLabelText(copy.fields.provider)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(copy.fields.template)).not.toBeInTheDocument();
        expect(screen.getByText(copy.fields.provider)).toBeInTheDocument();
        expect(screen.getByText('ooru')).toBeInTheDocument();
        expect(screen.getByText(copy.fields.template)).toBeInTheDocument();
        expect(screen.getByText('seeker-v1')).toBeInTheDocument();
        expect(screen.getByText(copy.editor.provider_kept)).toBeInTheDocument();
        expect(screen.queryByText(copy.editor.provider_not_copied)).not.toBeInTheDocument();
        expect(screen.queryByText(copy.editor.providers_unavailable)).not.toBeInTheDocument();
      });

      it('leaves out the template line when the config has none', () => {
        renderEditor({
          mode: 'edit',
          source: { ...saved, credentialTemplate: null },
          providers: [],
        });
        expect(screen.getByText('ooru')).toBeInTheDocument();
        expect(screen.queryByText(copy.fields.template)).not.toBeInTheDocument();
      });

      it('sends nothing on Save without a change', async () => {
        global.fetch = vi.fn();
        renderEditor({ mode: 'edit', source: saved, providers: [] });
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it('sends only the name when the name changed', async () => {
        global.fetch = vi.fn(async () => json(record));
        renderEditor({ mode: 'edit', source: saved, providers: [] });
        typeName('Renamed');
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).toEqual({ name: 'Renamed' });
      });

      it('says on a copy that the provider is not carried over, and creates without settings', async () => {
        global.fetch = vi.fn(async () => json(record, 201));
        renderEditor({ mode: 'copy', source: saved, providers: [] });
        expect(screen.getByText('ooru')).toBeInTheDocument();
        expect(screen.getByText(copy.editor.provider_not_copied)).toBeInTheDocument();
        expect(screen.queryByText(copy.editor.provider_kept)).not.toBeInTheDocument();
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).not.toHaveProperty('settings');
      });
    });

    describe('when the instance has other providers and the saved config names one not listed', () => {
      const saved: VerificationConfig = {
        ...config,
        credentialProvider: 'ooru',
        credentialTemplate: 'seeker-v1',
      };

      it('shows the saved provider selected, with a note that it is kept', () => {
        renderEditor({ mode: 'edit', source: saved, providers: ['ooru-v2'] });
        expect(screen.getByLabelText(copy.fields.provider)).toBeInTheDocument();
        expect(screen.getByLabelText(copy.fields.template)).toHaveValue('seeker-v1');
        expect(screen.getByText(copy.editor.provider_kept)).toBeInTheDocument();
      });

      it('saves a new name without sending settings', async () => {
        global.fetch = vi.fn(async () => json(record));
        renderEditor({ mode: 'edit', source: saved, providers: ['ooru-v2'] });
        typeName('Renamed');
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).toEqual({ name: 'Renamed' });
        expect(screen.queryByText(copy.errors.unknown_credential_provider)).not.toBeInTheDocument();
      });

      it('sends only the template when the template changed', async () => {
        global.fetch = vi.fn(async () => json(record));
        renderEditor({ mode: 'edit', source: saved, providers: ['ooru-v2'] });
        fireEvent.change(screen.getByLabelText(copy.fields.template), {
          target: { value: 'seeker-v2' },
        });
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).toEqual({ settings: { credential_template: 'seeker-v2' } });
      });

      it('refuses the unlisted provider on a copy and sends nothing', async () => {
        global.fetch = vi.fn();
        renderEditor({ mode: 'copy', source: saved, providers: ['ooru-v2'] });
        expect(screen.queryByText(copy.editor.provider_kept)).not.toBeInTheDocument();
        fireEvent.click(save());
        expect(
          await screen.findByText(copy.errors.unknown_credential_provider),
        ).toBeInTheDocument();
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it('shows no note when the saved provider is listed', () => {
        renderEditor({ mode: 'edit', source: saved, providers: ['ooru'] });
        expect(screen.queryByText(copy.editor.provider_kept)).not.toBeInTheDocument();
      });
    });

    it('shows no note when the instance has no providers and the saved config names none', () => {
      renderEditor({
        mode: 'edit',
        source: { ...config, credentialProvider: null, credentialTemplate: 'seeker-v1' },
        providers: [],
      });
      expect(screen.queryByText(copy.editor.provider_kept)).not.toBeInTheDocument();
      expect(screen.queryByText(copy.fields.provider)).not.toBeInTheDocument();
      expect(screen.queryByText('seeker-v1')).not.toBeInTheDocument();
    });

    describe('when the provider list could not be read', () => {
      const saved: VerificationConfig = {
        ...config,
        credentialProvider: 'ooru',
        credentialTemplate: 'seeker-v1',
      };

      it('hides the fields and says the saved provider is kept', () => {
        renderEditor({ mode: 'edit', source: saved, providers: null });
        expect(screen.queryByLabelText(copy.fields.provider)).not.toBeInTheDocument();
        expect(screen.queryByLabelText(copy.fields.template)).not.toBeInTheDocument();
        expect(screen.getByText(copy.editor.providers_unavailable)).toBeInTheDocument();
      });

      it('sends nothing on Save without a change', async () => {
        global.fetch = vi.fn();
        renderEditor({ mode: 'edit', source: saved, providers: null });
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(global.fetch).not.toHaveBeenCalled();
      });

      it('sends only the name when the name changed', async () => {
        global.fetch = vi.fn(async () => json(record));
        renderEditor({ mode: 'edit', source: saved, providers: null });
        typeName('Renamed');
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).toEqual({ name: 'Renamed' });
      });

      it('creates without settings and shows the same notice', async () => {
        global.fetch = vi.fn(async () => json(record, 201));
        renderEditor({ mode: 'copy', source: saved, providers: null });
        expect(screen.getByText(copy.editor.providers_unavailable)).toBeInTheDocument();
        fireEvent.click(save());
        await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
        expect(sent().body).not.toHaveProperty('settings');
      });
    });

    it('shows them when the instance has providers, and sends the chosen values', async () => {
      global.fetch = vi.fn(async () => json(record, 201));
      renderEditor({ providers: ['ooru', 'other'] });
      typeName('Seeker credential');
      fireEvent.click(include('name'));
      fireEvent.click(required('name'));
      await chooseOption(screen.getByLabelText(copy.fields.provider), 'ooru');
      fireEvent.change(screen.getByLabelText(copy.fields.template), {
        target: { value: 'seeker-v1' },
      });
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
      expect(sent().body).toMatchObject({
        settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
      });
    });
  });

  describe('checks on Save', () => {
    it('asks for a name, shows it under the field and sends nothing', async () => {
      global.fetch = vi.fn();
      renderEditor();
      fireEvent.click(include('name'));
      fireEvent.click(required('name'));
      fireEvent.click(save());
      const message = await screen.findByText(copy.errors.name_required);
      expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
      expect(nameInput()).toHaveAttribute('aria-describedby', message.id);
      expect(global.fetch).not.toHaveBeenCalled();
      typeName('Seeker credential');
      expect(screen.queryByText(copy.errors.name_required)).not.toBeInTheDocument();
      expect(nameInput()).not.toHaveAttribute('aria-invalid');
    });

    it('asks for an attribute when none is included', async () => {
      global.fetch = vi.fn();
      renderEditor();
      typeName('Seeker credential');
      fireEvent.click(save());
      const message = await screen.findByText(copy.errors.none_included);
      expect(screen.getByRole('group', { name: copy.editor.attributes })).toHaveAttribute(
        'aria-describedby',
        message.id,
      );
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('asks for a required attribute when none is marked', async () => {
      global.fetch = vi.fn();
      renderEditor();
      typeName('Seeker credential');
      fireEvent.click(include('name'));
      fireEvent.click(save());
      expect(await screen.findByText(copy.errors.no_required_attribute)).toBeInTheDocument();
      expect(global.fetch).not.toHaveBeenCalled();
      fireEvent.click(required('name'));
      expect(screen.queryByText(copy.errors.no_required_attribute)).not.toBeInTheDocument();
    });

    it('keeps Save enabled while the form has errors', async () => {
      global.fetch = vi.fn();
      renderEditor();
      fireEvent.click(save());
      await screen.findByText(copy.errors.name_required);
      expect(save()).toBeEnabled();
    });
  });

  describe('create', () => {
    function fill() {
      typeName('  Seeker credential ');
      fireEvent.change(screen.getByLabelText(copy.fields.description), {
        target: { value: 'Details.' },
      });
      fireEvent.click(include('location'));
      fireEvent.click(include('name'));
      fireEvent.click(required('name'));
    }

    it('posts the config with an idempotency key, then opens the tab and refreshes', async () => {
      global.fetch = vi.fn(async () => json(record, 201));
      renderEditor();
      fill();
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
      expect(refresh).toHaveBeenCalled();
      const request = sent();
      expect(request.url).toBe(`${BFF}/create`);
      expect(request.method).toBe('POST');
      expect(request.headers).toEqual({
        'Content-Type': 'application/json',
        'Idempotency-Key': expect.stringMatching(/^[0-9a-f-]{36}$/),
      });
      expect(request.body).toEqual({
        config_type: 'vc',
        profile_type: 'seeker',
        schema_version: 'profile_1.0',
        name: 'Seeker credential',
        description: 'Details.',
        attributes: [
          { key: 'name', required: true },
          { key: 'location', required: false },
        ],
      });
    });

    it('disables Save while the request runs', async () => {
      let finish: (res: Response) => void = () => undefined;
      global.fetch = vi.fn(() => new Promise<Response>((resolve) => (finish = resolve)));
      renderEditor();
      fill();
      fireEvent.click(save());
      await waitFor(() => expect(save()).toBeDisabled());
      finish(json(record, 201));
      await waitFor(() => expect(push).toHaveBeenCalled());
    });

    it('says so when the profile type already has a config, and stays on the page', async () => {
      global.fetch = vi.fn(async () =>
        json(
          { code: 'verification_config_exists', error: { code: 'VERIFICATION_CONFIG_EXISTS' } },
          409,
        ),
      );
      renderEditor();
      fill();
      fireEvent.click(save());
      expect(await screen.findByText(copy.errors.exists)).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
      expect(save()).toBeEnabled();
    });

    it('says so when an identical config exists', async () => {
      global.fetch = vi.fn(async () => json({ code: 'verification_config_duplicate' }, 409));
      renderEditor();
      fill();
      fireEvent.click(save());
      expect(await screen.findByText(copy.errors.duplicate)).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
      expect(screen.queryByRole('button', { name: copy.reload })).not.toBeInTheDocument();
    });

    it('puts the server field errors on their row and field', async () => {
      global.fetch = vi.fn(async () =>
        json(
          {
            code: 'schema_validation',
            errors: [
              { pointer: '/attributes/1/key', code: 'unknown_attribute' },
              { pointer: '/name', code: 'maxLength' },
            ],
          },
          400,
        ),
      );
      renderEditor();
      fill();
      fireEvent.click(save());
      const rowMessage = await screen.findByText(copy.errors.unknown_attribute);
      expect(include('location')).toHaveAttribute('aria-invalid', 'true');
      expect(include('location')).toHaveAttribute('aria-describedby', rowMessage.id);
      expect(include('name')).not.toHaveAttribute('aria-invalid');
      expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
      expect(push).not.toHaveBeenCalled();
      fireEvent.click(include('location'));
      expect(screen.queryByText(copy.errors.unknown_attribute)).not.toBeInTheDocument();
    });

    it('shows one message when the server names no field', async () => {
      global.fetch = vi.fn(async () => json({ error: { code: 'INTERNAL' } }, 500));
      renderEditor();
      fill();
      fireEvent.click(save());
      expect(await screen.findByText(messages.console.errors.server)).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
    });

    it('refreshes when the reply could not be read', async () => {
      vi.spyOn(console, 'error').mockImplementation(() => undefined);
      global.fetch = vi.fn(async () => new Response('<html>', { status: 201 }));
      renderEditor();
      fill();
      fireEvent.click(save());
      expect(await screen.findByText(messages.console.errors.response_shape)).toBeInTheDocument();
      expect(refresh).toHaveBeenCalled();
      expect(push).not.toHaveBeenCalled();
    });
  });

  describe('edit', () => {
    it('starts from the saved config', () => {
      renderEditor({ mode: 'edit', source: config });
      expect(nameInput()).toHaveValue('Seeker credential');
      expect(include('name')).toBeChecked();
      expect(required('name')).toBeChecked();
      expect(include('location')).toBeChecked();
      expect(required('location')).not.toBeChecked();
      expect(include('phone')).not.toBeChecked();
      expect(screen.getByText('2 of 4 included, 1 required')).toBeInTheDocument();
    });

    it('sends only the changed fields with If-Match', async () => {
      global.fetch = vi.fn(async () => json(record));
      renderEditor({ mode: 'edit', source: config });
      typeName('Renamed');
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
      expect(refresh).toHaveBeenCalled();
      expect(sent()).toEqual({
        url: `${BFF}/update/${ID}`,
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json', 'If-Match': '"3"' },
        body: { name: 'Renamed' },
      });
    });

    it('sends the whole attribute list when an attribute changed, and null to clear the description', async () => {
      global.fetch = vi.fn(async () => json(record));
      renderEditor({ mode: 'edit', source: config });
      fireEvent.click(required('location'));
      fireEvent.change(screen.getByLabelText(copy.fields.description), { target: { value: '' } });
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalled());
      expect(sent().body).toEqual({
        description: null,
        attributes: [
          { key: 'name', required: true },
          { key: 'location', required: true },
        ],
      });
    });

    it('sends nothing when nothing changed, and opens the tab', async () => {
      global.fetch = vi.fn();
      renderEditor({ mode: 'edit', source: config });
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
      expect(global.fetch).not.toHaveBeenCalled();
    });

    it('shows the general message when the server names a field that is not shown', async () => {
      global.fetch = vi.fn(async () =>
        json(
          {
            code: 'schema_validation',
            errors: [
              { pointer: '/settings/credential_provider', code: 'unknown_credential_provider' },
            ],
          },
          400,
        ),
      );
      renderEditor({ mode: 'edit', source: config, providers: [] });
      typeName('Renamed');
      fireEvent.click(save());
      expect(await screen.findByText(messages.console.errors.generic)).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
      expect(save()).toBeEnabled();
    });

    it('keeps the placed errors and adds the general message when only some fields are shown', async () => {
      global.fetch = vi.fn(async () =>
        json(
          {
            code: 'schema_validation',
            errors: [
              { pointer: '/name', code: 'maxLength' },
              { pointer: '/settings/credential_template', code: 'invalid_settings' },
            ],
          },
          400,
        ),
      );
      renderEditor({ mode: 'edit', source: config, providers: [] });
      typeName('Renamed');
      fireEvent.click(save());
      expect(await screen.findByText(messages.console.errors.generic)).toBeInTheDocument();
      expect(nameInput()).toHaveAttribute('aria-invalid', 'true');
    });

    it('says someone else changed the config on a 412, and reloads on request', async () => {
      global.fetch = vi.fn(async () => json({ code: 'precondition_failed' }, 412));
      const view = renderEditor({ mode: 'edit', source: config });
      typeName('Renamed');
      fireEvent.click(save());
      expect(await screen.findByText(copy.errors.conflict)).toBeInTheDocument();
      expect(push).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: copy.reload }));
      expect(refresh).toHaveBeenCalled();
      // The refreshed page passes the newer config down.
      view.rerender(editor({ mode: 'edit', source: { ...config, name: 'Theirs', version: 4 } }));
      expect(nameInput()).toHaveValue('Theirs');
      expect(screen.queryByText(copy.errors.conflict)).not.toBeInTheDocument();
    });
  });

  describe('copy', () => {
    const source: VerificationConfig = {
      ...config,
      status: 'retired',
      attributes: [...config.attributes, { key: 'gone', required: true }],
    };

    it('starts from the source, without the keys the schema lacks, and creates a new config', async () => {
      global.fetch = vi.fn(async () => json(record, 201));
      renderEditor({ mode: 'copy', source });
      expect(nameInput()).toHaveValue('Seeker credential');
      expect(screen.getByText('2 of 4 included, 1 required')).toBeInTheDocument();
      fireEvent.click(save());
      await waitFor(() => expect(push).toHaveBeenCalledWith(TAB));
      const request = sent();
      expect(request.url).toBe(`${BFF}/create`);
      expect(request.method).toBe('POST');
      expect(request.headers).not.toHaveProperty('If-Match');
      expect(request.body).toMatchObject({
        name: 'Seeker credential',
        attributes: [
          { key: 'name', required: true },
          { key: 'location', required: false },
        ],
      });
    });
  });

  it('links back to the VC Config tab', () => {
    renderEditor();
    expect(screen.getByRole('link', { name: copy.editor.cancel })).toHaveAttribute('href', TAB);
  });
});
