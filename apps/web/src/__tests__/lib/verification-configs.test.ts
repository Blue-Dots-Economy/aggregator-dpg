// The pure helpers of the VC config pages: paths, counts, request bodies and error mapping.

import { describe, it, expect } from 'vitest';
import {
  VC_SETTINGS_PATH,
  checkEditorState,
  configAttributeRole,
  configCounts,
  createBody,
  editorStateOf,
  etagOf,
  mapFieldErrors,
  saveFailure,
  schemaKeysOf,
  updateBody,
  vcEditorHref,
  vcTabHref,
  type ConfigEditorState,
  type VerificationConfig,
} from '@/lib/verification-configs';
import type { ProfileAttribute, ProfileItemType } from '@/lib/profile-type-attributes';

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
    { title: 'Personal', attributes: [attribute('name'), attribute('phone')] },
    { title: null, attributes: [attribute('location'), attribute('age')] },
  ],
};

const config: VerificationConfig = {
  id: '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a',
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

const scope = { profileType: 'seeker', schemaVersion: 'profile_1.0' };
const keys = schemaKeysOf(itemType);

const state = (over: Partial<ConfigEditorState> = {}): ConfigEditorState => ({
  ...editorStateOf(config, keys),
  ...over,
});

describe('etagOf', () => {
  it('is the quoted version number', () => {
    expect(etagOf(3)).toBe('"3"');
    expect(etagOf(1)).toBe('"1"');
  });
});

describe('paths', () => {
  it('builds the tab link for a profile type and schema version', () => {
    expect(vcTabHref('seeker', 'profile_1.0')).toBe(
      `${VC_SETTINGS_PATH}?tab=vc&type=seeker&item=profile_1.0`,
    );
  });

  it('builds the editor link, with the config or the copy source when given', () => {
    expect(vcEditorHref({ type: 'seeker', item: 'profile 1' })).toBe(
      `${VC_SETTINGS_PATH}/vc/edit?type=seeker&item=profile+1`,
    );
    expect(vcEditorHref({ type: 'seeker', item: 'p', config: 'abc' })).toContain('&config=abc');
    expect(vcEditorHref({ type: 'seeker', item: 'p', copy: 'abc' })).toContain('&copy=abc');
  });
});

describe('configCounts and configAttributeRole', () => {
  it('counts the schema attributes the config holds and requires', () => {
    expect(configCounts(config, itemType)).toEqual({ total: 4, included: 3, required: 2 });
  });

  it('leaves out config keys the schema lacks', () => {
    const stale = {
      ...config,
      attributes: [...config.attributes, { key: 'gone', required: true }],
    };
    expect(configCounts(stale, itemType)).toEqual({ total: 4, included: 3, required: 2 });
  });

  it('says what part an attribute has', () => {
    expect(configAttributeRole(config, 'name')).toBe('required');
    expect(configAttributeRole(config, 'location')).toBe('optional');
    expect(configAttributeRole(config, 'age')).toBe('none');
  });
});

describe('editorStateOf', () => {
  it('starts empty without a source config', () => {
    expect(editorStateOf(null, keys)).toEqual({
      name: '',
      description: '',
      provider: '',
      template: '',
      attributes: {},
    });
  });

  it('takes the values of the source config', () => {
    expect(editorStateOf(config, keys)).toEqual({
      name: 'Seeker credential',
      description: 'Details in the credential.',
      provider: 'ooru',
      template: 'seeker-v1',
      attributes: { name: true, phone: true, location: false },
    });
  });

  it('keeps only the keys the schema has', () => {
    const source = {
      ...config,
      attributes: [...config.attributes, { key: 'gone', required: true }],
    };
    expect(editorStateOf(source, ['name', 'location']).attributes).toEqual({
      name: true,
      location: false,
    });
  });
});

describe('createBody', () => {
  it('sends the scope, the trimmed name and the attributes in schema order', () => {
    const body = createBody(
      scope,
      state({ name: '  New  ', attributes: { location: false, name: true } }),
      keys,
      ['ooru'],
    );
    expect(body).toEqual({
      config_type: 'vc',
      profile_type: 'seeker',
      schema_version: 'profile_1.0',
      name: 'New',
      description: 'Details in the credential.',
      attributes: [
        { key: 'name', required: true },
        { key: 'location', required: false },
      ],
      settings: { credential_provider: 'ooru', credential_template: 'seeker-v1' },
    });
  });

  it('leaves out a blank description and blank settings', () => {
    const body = createBody(scope, state({ description: ' ', provider: '', template: '' }), keys, [
      'ooru',
    ]);
    expect(body).not.toHaveProperty('description');
    expect(body).not.toHaveProperty('settings');
  });

  it('sends no settings when the instance has no providers', () => {
    expect(createBody(scope, state(), keys, [])).not.toHaveProperty('settings');
  });

  it('sends no settings when the provider list could not be read', () => {
    expect(createBody(scope, state(), keys, null)).not.toHaveProperty('settings');
  });
});

describe('updateBody', () => {
  it('is empty when nothing changed', () => {
    expect(updateBody(config, state(), keys, ['ooru'])).toEqual({});
  });

  it('holds only the changed fields', () => {
    expect(updateBody(config, state({ name: 'Renamed' }), keys, ['ooru'])).toEqual({
      name: 'Renamed',
    });
    expect(
      updateBody(config, state({ attributes: { name: true, phone: false } }), keys, ['ooru']),
    ).toEqual({
      attributes: [
        { key: 'name', required: true },
        { key: 'phone', required: false },
      ],
    });
  });

  it('clears the description with null', () => {
    expect(updateBody(config, state({ description: '' }), keys, ['ooru'])).toEqual({
      description: null,
    });
  });

  it('does not send the attributes when only their order differs', () => {
    const reordered = { ...config, attributes: [...config.attributes].reverse() };
    expect(updateBody(reordered, state(), keys, ['ooru'])).toEqual({});
  });

  it('sends the attributes when the saved config holds a key the schema lacks', () => {
    const stale = {
      ...config,
      attributes: [...config.attributes, { key: 'gone', required: false }],
    };
    expect(updateBody(stale, editorStateOf(stale, keys), keys, ['ooru'])).toEqual({
      attributes: [
        { key: 'name', required: true },
        { key: 'phone', required: true },
        { key: 'location', required: false },
      ],
    });
  });

  it('sends only the settings keys that changed, and null for a cleared one', () => {
    expect(updateBody(config, state({ template: '' }), keys, ['ooru'])).toEqual({
      settings: { credential_template: null },
    });
    expect(updateBody(config, state({ template: 'seeker-v2' }), keys, ['ooru'])).toEqual({
      settings: { credential_template: 'seeker-v2' },
    });
    expect(updateBody(config, state({ provider: '' }), keys, ['ooru'])).toEqual({
      settings: { credential_provider: null },
    });
    expect(
      updateBody(config, state({ provider: 'other', template: 't2' }), keys, ['ooru', 'other']),
    ).toEqual({ settings: { credential_provider: 'other', credential_template: 't2' } });
  });

  it('sends no provider when the saved one is not in a list that has others', () => {
    expect(updateBody(config, state({ name: 'Renamed' }), keys, ['ooru-v2'])).toEqual({
      name: 'Renamed',
    });
    expect(updateBody(config, state({ template: 'seeker-v2' }), keys, ['ooru-v2'])).toEqual({
      settings: { credential_template: 'seeker-v2' },
    });
  });

  it('sends no settings when the instance has no providers and the config names none', () => {
    const plain = { ...config, credentialProvider: null };
    expect(updateBody(plain, state({ provider: '', template: '' }), keys, [])).toEqual({});
    expect(updateBody(plain, editorStateOf(plain, keys), keys, [])).toEqual({});
  });

  it('never sends settings when the provider list could not be read', () => {
    expect(updateBody(config, state(), keys, null)).toEqual({});
    expect(updateBody(config, state({ name: 'Renamed' }), keys, null)).toEqual({ name: 'Renamed' });
    expect(updateBody(config, state({ provider: '', template: '' }), keys, null)).toEqual({});
  });

  it('never sends settings when the instance has no providers, so a saved provider stays', () => {
    expect(updateBody(config, state(), keys, [])).toEqual({});
    expect(updateBody(config, state({ name: 'Renamed' }), keys, [])).toEqual({ name: 'Renamed' });
    expect(updateBody(config, state({ provider: '', template: '' }), keys, [])).toEqual({});
    const noTemplate = { ...config, credentialTemplate: null };
    expect(updateBody(noTemplate, editorStateOf(noTemplate, keys), keys, [])).toEqual({});
  });
});

describe('checkEditorState', () => {
  const check = (s: ConfigEditorState, providers: readonly string[] = ['ooru']) =>
    checkEditorState(scope, s, keys, providers);

  it('accepts a valid config', () => {
    expect(check(state())).toEqual({ fields: {}, rows: {}, form: [] });
  });

  it('needs a name', () => {
    expect(check(state({ name: '  ' })).fields).toEqual({ name: 'name_required' });
  });

  it('limits the name and the description', () => {
    const issues = check(state({ name: 'n'.repeat(81), description: 'd'.repeat(501) }));
    expect(issues.fields).toEqual({ name: 'name_too_long', description: 'description_too_long' });
  });

  it('needs an attribute', () => {
    expect(check(state({ attributes: {} })).fields).toEqual({ attributes: 'none_included' });
  });

  it('needs a required attribute', () => {
    expect(check(state({ attributes: { name: false } })).fields).toEqual({
      attributes: 'no_required_attribute',
    });
  });

  it('does not check the provider when the provider list could not be read', () => {
    expect(checkEditorState(scope, state({ provider: 'other' }), keys, null)).toEqual({
      fields: {},
      rows: {},
      form: [],
    });
  });

  it('refuses a provider the instance does not allow', () => {
    expect(check(state({ provider: 'other' })).fields).toEqual({
      provider: 'unknown_credential_provider',
    });
  });
});

describe('mapFieldErrors', () => {
  const sent = [{ key: 'name' }, { key: 'phone' }, { key: 'location' }];

  it('puts an attribute error on the row of its key', () => {
    const issues = mapFieldErrors(
      [
        { pointer: '/attributes/2/key', code: 'unknown_attribute' },
        { pointer: '/attributes/0/key', code: 'duplicate_attribute' },
      ],
      sent,
    );
    expect(issues.rows).toEqual({ location: 'unknown_attribute', name: 'duplicate_attribute' });
    expect(issues.form).toEqual([]);
  });

  it('puts field errors on their field', () => {
    const issues = mapFieldErrors(
      [
        { pointer: '/attributes', code: 'no_required_attribute' },
        { pointer: '/settings/credential_provider', code: 'unknown_credential_provider' },
        { pointer: '/settings/credential_template', code: 'invalid_settings' },
        { pointer: '/name', code: 'maxLength' },
        { pointer: '/description', code: 'something_new' },
      ],
      sent,
    );
    expect(issues.fields).toEqual({
      attributes: 'no_required_attribute',
      provider: 'unknown_credential_provider',
      template: 'invalid_settings',
      name: 'invalid',
      description: 'invalid',
    });
  });

  it('keeps an error it cannot place as a form message', () => {
    const issues = mapFieldErrors(
      [
        { pointer: '/schema_version', code: 'unknown_schema_version' },
        { pointer: '/attributes/9/key', code: 'unknown_attribute' },
        { pointer: '/elsewhere', code: 'odd' },
      ],
      sent,
    );
    expect(issues.fields).toEqual({});
    expect(issues.rows).toEqual({});
    expect(issues.form).toEqual(['unknown_schema_version', 'unknown_attribute', 'invalid']);
  });
});

describe('saveFailure', () => {
  const failed = (status: number, code?: string) => ({
    status,
    error: code === undefined ? {} : { code },
  });

  it('asks for a reload when the config changed elsewhere', () => {
    expect(saveFailure(failed(412, 'precondition_failed'))).toEqual({
      key: 'settings.vc_config.errors.conflict',
      reload: true,
    });
  });

  it('names a duplicate, an existing, a retired and a missing config', () => {
    expect(saveFailure(failed(409, 'verification_config_duplicate')).key).toBe(
      'settings.vc_config.errors.duplicate',
    );
    expect(saveFailure(failed(409, 'VERIFICATION_CONFIG_EXISTS')).key).toBe(
      'settings.vc_config.errors.exists',
    );
    expect(saveFailure(failed(409, 'verification_config_retired')).key).toBe(
      'settings.vc_config.errors.retired',
    );
    expect(saveFailure(failed(404, 'verification_config_not_found'))).toEqual({
      key: 'settings.vc_config.errors.not_found',
      reload: false,
    });
  });

  it('falls back to the console error messages', () => {
    expect(saveFailure(failed(0)).key).toBe('errors.network');
    expect(saveFailure(failed(500)).key).toBe('errors.server');
    expect(saveFailure(failed(200, 'RESPONSE_SHAPE')).key).toBe('errors.response_shape');
  });

  describe('with a saved config whose provider the list does not have', () => {
    const checkSaved = (s: ConfigEditorState) =>
      checkEditorState(scope, s, keys, ['ooru-v2'], config);

    it('accepts the saved provider when it is not changed', () => {
      expect(checkSaved(state({ name: 'Renamed' }))).toEqual({ fields: {}, rows: {}, form: [] });
      expect(checkSaved(state({ template: 'seeker-v2' })).fields).toEqual({});
    });

    it('refuses another provider the list does not have', () => {
      expect(checkSaved(state({ provider: 'other' })).fields).toEqual({
        provider: 'unknown_credential_provider',
      });
    });

    it('accepts a listed provider and no provider', () => {
      expect(checkSaved(state({ provider: 'ooru-v2' })).fields).toEqual({});
      expect(checkSaved(state({ provider: '' })).fields).toEqual({});
    });

    it('still refuses that provider without the saved config', () => {
      expect(checkEditorState(scope, state(), keys, ['ooru-v2']).fields).toEqual({
        provider: 'unknown_credential_provider',
      });
      expect(checkEditorState(scope, state(), keys, ['ooru-v2'], null).fields).toEqual({
        provider: 'unknown_credential_provider',
      });
    });
  });
});
