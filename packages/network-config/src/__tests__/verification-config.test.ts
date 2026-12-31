// Shape and content checks of a verification config.

import { describe, it, expect } from 'vitest';
import {
  CONFIG_DESCRIPTION_MAX_LENGTH,
  CONFIG_NAME_MAX_LENGTH,
  ConfigAttributeSchema,
  CreateVerificationConfigInputSchema,
  MAX_CONFIG_ATTRIBUTES,
  UpdateVerificationConfigInputSchema,
  VERIFICATION_CONFIG_STATUSES,
  VERIFICATION_CONFIG_TYPES,
  VcSettingsSchema,
  checkVerificationConfig,
  mergeSettings,
  settingsSchemaFor,
  unknownAttributeKeys,
  type VerificationConfigContent,
  type VerificationConfigContext,
} from '../verification-config.js';

const createInput = {
  config_type: 'vc',
  profile_type: 'seeker',
  schema_version: 'profile_1.0',
  name: 'Seeker credential',
  attributes: [
    { key: 'name', required: true },
    { key: 'location', required: false },
  ],
};

function attributesOfLength(count: number) {
  return Array.from({ length: count }, (_, i) => ({ key: `k${i}`, required: i === 0 }));
}

const context: VerificationConfigContext = {
  profileTypes: {
    seeker: {
      'profile_1.0': ['name', 'phone', 'location'],
      'profile_2.0': ['name'],
    },
    provider: { 'profile_1.0': ['title'] },
  },
  credentialProviders: ['ooru'],
};

const config: VerificationConfigContent = {
  config_type: 'vc',
  profile_type: 'seeker',
  schema_version: 'profile_1.0',
  attributes: [
    { key: 'name', required: true },
    { key: 'phone', required: true },
    { key: 'location', required: false },
  ],
  settings: { credential_provider: 'ooru', credential_template: 'bluedots-seeker-v1' },
};

describe('constants', () => {
  it('holds the allowed types, statuses and limits', () => {
    expect(VERIFICATION_CONFIG_TYPES).toEqual(['vc']);
    expect(VERIFICATION_CONFIG_STATUSES).toEqual(['active', 'retired']);
    expect(MAX_CONFIG_ATTRIBUTES).toBe(200);
    expect(CONFIG_NAME_MAX_LENGTH).toBe(80);
    expect(CONFIG_DESCRIPTION_MAX_LENGTH).toBe(500);
  });
});

describe('ConfigAttributeSchema', () => {
  it('accepts a key with a required flag', () => {
    expect(ConfigAttributeSchema.safeParse({ key: 'name', required: true }).success).toBe(true);
  });

  it('rejects an empty key and a missing flag', () => {
    expect(ConfigAttributeSchema.safeParse({ key: '', required: true }).success).toBe(false);
    expect(ConfigAttributeSchema.safeParse({ key: 'name' }).success).toBe(false);
  });
});

describe('VcSettingsSchema', () => {
  it('accepts no fields, one field or both', () => {
    expect(VcSettingsSchema.safeParse({}).success).toBe(true);
    expect(VcSettingsSchema.safeParse({ credential_provider: 'ooru' }).success).toBe(true);
    expect(
      VcSettingsSchema.safeParse({ credential_provider: 'ooru', credential_template: 't1' })
        .success,
    ).toBe(true);
  });

  it('rejects an empty value and an unknown key', () => {
    expect(VcSettingsSchema.safeParse({ credential_provider: '' }).success).toBe(false);
    expect(VcSettingsSchema.safeParse({ credential_template: '' }).success).toBe(false);
    expect(VcSettingsSchema.safeParse({ level: 'basic' }).success).toBe(false);
  });
});

describe('mergeSettings', () => {
  const stored = { credential_provider: 'ooru', credential_template: 'v1' };

  it('keeps a key the patch does not have', () => {
    expect(mergeSettings(stored, { credential_template: 'v2' })).toEqual({
      credential_provider: 'ooru',
      credential_template: 'v2',
    });
  });

  it('removes a key set to null', () => {
    expect(mergeSettings(stored, { credential_provider: null })).toEqual({
      credential_template: 'v1',
    });
  });

  it('adds a key and ignores null for a key that is not stored', () => {
    expect(mergeSettings({}, { credential_provider: 'ooru', credential_template: null })).toEqual({
      credential_provider: 'ooru',
    });
  });

  it('changes nothing for an empty patch and does not change its inputs', () => {
    const merged = mergeSettings(stored, {});
    expect(merged).toEqual(stored);
    expect(merged).not.toBe(stored);
  });
});

describe('settingsSchemaFor', () => {
  it('returns the vc settings schema for vc', () => {
    expect(settingsSchemaFor('vc')).toBe(VcSettingsSchema);
  });
});

describe('CreateVerificationConfigInputSchema', () => {
  it('accepts the needed fields and defaults settings to an empty object', () => {
    const parsed = CreateVerificationConfigInputSchema.safeParse(createInput);
    expect(parsed.success).toBe(true);
    expect(parsed.data?.settings).toEqual({});
    expect(parsed.data?.description).toBeUndefined();
  });

  it('accepts a description, a null description and settings', () => {
    const parsed = CreateVerificationConfigInputSchema.safeParse({
      ...createInput,
      description: 'Details in the credential.',
      settings: { credential_provider: 'ooru' },
    });
    expect(parsed.success).toBe(true);
    expect(parsed.data?.settings).toEqual({ credential_provider: 'ooru' });
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, description: null }).success,
    ).toBe(true);
  });

  it('rejects a config type that is not allowed', () => {
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, config_type: 'verification' })
        .success,
    ).toBe(false);
  });

  it('rejects an empty profile type and an empty schema version', () => {
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, profile_type: '' }).success,
    ).toBe(false);
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, schema_version: '' }).success,
    ).toBe(false);
  });

  it('trims the name and applies the length bounds to the trimmed value', () => {
    const parse = (name: string) =>
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, name });
    expect(parse('  Seeker  ').data?.name).toBe('Seeker');
    expect(parse('').success).toBe(false);
    expect(parse('   ').success).toBe(false);
    expect(parse('a').success).toBe(true);
    expect(parse('a'.repeat(CONFIG_NAME_MAX_LENGTH)).success).toBe(true);
    expect(parse('a'.repeat(CONFIG_NAME_MAX_LENGTH + 1)).success).toBe(false);
  });

  it('applies the description length bound', () => {
    const parse = (description: string) =>
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, description });
    expect(parse('d'.repeat(CONFIG_DESCRIPTION_MAX_LENGTH)).success).toBe(true);
    expect(parse('d'.repeat(CONFIG_DESCRIPTION_MAX_LENGTH + 1)).success).toBe(false);
  });

  it('rejects an empty attribute list', () => {
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, attributes: [] }).success,
    ).toBe(false);
  });

  it('accepts the largest attribute list and rejects one more', () => {
    const parse = (count: number) =>
      CreateVerificationConfigInputSchema.safeParse({
        ...createInput,
        attributes: attributesOfLength(count),
      });
    expect(parse(MAX_CONFIG_ATTRIBUTES).success).toBe(true);
    expect(parse(MAX_CONFIG_ATTRIBUTES + 1).success).toBe(false);
  });

  it('rejects a missing needed field', () => {
    const { name: _name, ...withoutName } = createInput;
    const { attributes: _attributes, ...withoutAttributes } = createInput;
    expect(CreateVerificationConfigInputSchema.safeParse(withoutName).success).toBe(false);
    expect(CreateVerificationConfigInputSchema.safeParse(withoutAttributes).success).toBe(false);
  });

  it('rejects fields the server sets and any other unknown field', () => {
    for (const extra of [
      { id: '0193f8c2-7d1e-7c7a-9b1f-2f6f0c1d2e3a' },
      { attributes_hash: 'abc' },
      { status: 'retired' },
      { version: 4 },
      { anything: true },
    ]) {
      expect(
        CreateVerificationConfigInputSchema.safeParse({ ...createInput, ...extra }).success,
      ).toBe(false);
    }
  });

  it('rejects an unknown field inside an attribute', () => {
    expect(
      CreateVerificationConfigInputSchema.safeParse({
        ...createInput,
        attributes: [{ key: 'name', required: true, label: 'Name' }],
      }).success,
    ).toBe(false);
  });

  it('rejects settings that are not an object', () => {
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, settings: 'ooru' }).success,
    ).toBe(false);
    expect(
      CreateVerificationConfigInputSchema.safeParse({ ...createInput, settings: ['ooru'] }).success,
    ).toBe(false);
  });
});

describe('UpdateVerificationConfigInputSchema', () => {
  it('accepts any single field', () => {
    for (const body of [
      { name: 'New name' },
      { description: 'New text' },
      { attributes: [{ key: 'name', required: true }] },
      { settings: {} },
    ]) {
      expect(UpdateVerificationConfigInputSchema.safeParse(body).success).toBe(true);
    }
  });

  it('keeps a null description as null and an absent one as absent', () => {
    const cleared = UpdateVerificationConfigInputSchema.safeParse({ description: null });
    expect(cleared.success).toBe(true);
    expect(cleared.data?.description).toBeNull();

    const untouched = UpdateVerificationConfigInputSchema.safeParse({ name: 'New name' });
    expect(untouched.success).toBe(true);
    expect(untouched.data && 'description' in untouched.data).toBe(false);
    expect(untouched.data && 'settings' in untouched.data).toBe(false);
  });

  it('rejects a body with no fields', () => {
    expect(UpdateVerificationConfigInputSchema.safeParse({}).success).toBe(false);
  });

  it('rejects the scope fields and any other unknown field', () => {
    for (const extra of [
      { config_type: 'vc' },
      { profile_type: 'provider' },
      { schema_version: 'profile_2.0' },
      { status: 'retired' },
      { anything: true },
    ]) {
      expect(
        UpdateVerificationConfigInputSchema.safeParse({ name: 'New name', ...extra }).success,
      ).toBe(false);
    }
  });

  it('applies the same bounds as create', () => {
    const parse = (body: unknown) => UpdateVerificationConfigInputSchema.safeParse(body).success;
    expect(parse({ name: '  ' })).toBe(false);
    expect(parse({ name: 'a'.repeat(CONFIG_NAME_MAX_LENGTH + 1) })).toBe(false);
    expect(parse({ description: 'd'.repeat(CONFIG_DESCRIPTION_MAX_LENGTH + 1) })).toBe(false);
    expect(parse({ attributes: [] })).toBe(false);
    expect(parse({ attributes: attributesOfLength(MAX_CONFIG_ATTRIBUTES) })).toBe(true);
    expect(parse({ attributes: attributesOfLength(MAX_CONFIG_ATTRIBUTES + 1) })).toBe(false);
  });
});

describe('checkVerificationConfig', () => {
  it('returns no errors for a valid config', () => {
    expect(checkVerificationConfig(config, context)).toEqual([]);
  });

  it('returns no errors when settings are empty', () => {
    expect(checkVerificationConfig({ ...config, settings: {} }, context)).toEqual([]);
  });

  it('reports an unknown profile type', () => {
    expect(checkVerificationConfig({ ...config, profile_type: 'employer' }, context)).toEqual([
      { pointer: '/profile_type', code: 'unknown_profile_type' },
    ]);
  });

  it('does not report schema version or attribute errors for an unknown profile type', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        profile_type: 'employer',
        schema_version: 'profile_9.0',
        attributes: [{ key: 'nowhere', required: true }],
      },
      context,
    );
    expect(errors).toEqual([{ pointer: '/profile_type', code: 'unknown_profile_type' }]);
  });

  it('does not take a profile type from the object prototype', () => {
    expect(checkVerificationConfig({ ...config, profile_type: 'toString' }, context)).toEqual([
      { pointer: '/profile_type', code: 'unknown_profile_type' },
    ]);
    expect(checkVerificationConfig({ ...config, schema_version: 'constructor' }, context)).toEqual([
      { pointer: '/schema_version', code: 'unknown_schema_version' },
    ]);
  });

  it('reports an unknown schema version', () => {
    expect(checkVerificationConfig({ ...config, schema_version: 'profile_9.0' }, context)).toEqual([
      { pointer: '/schema_version', code: 'unknown_schema_version' },
    ]);
  });

  it('does not report attribute errors for an unknown schema version', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        schema_version: 'profile_9.0',
        attributes: [{ key: 'nowhere', required: true }],
      },
      context,
    );
    expect(errors).toEqual([{ pointer: '/schema_version', code: 'unknown_schema_version' }]);
  });

  it('checks the keys against the chosen schema version only', () => {
    expect(checkVerificationConfig({ ...config, schema_version: 'profile_2.0' }, context)).toEqual([
      { pointer: '/attributes/1/key', code: 'unknown_attribute' },
      { pointer: '/attributes/2/key', code: 'unknown_attribute' },
    ]);
  });

  it('reports one error per unknown key, at its index', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        attributes: [
          { key: 'name', required: true },
          { key: 'ghost', required: false },
          { key: 'phone', required: false },
          { key: 'other', required: false },
        ],
      },
      context,
    );
    expect(errors).toEqual([
      { pointer: '/attributes/1/key', code: 'unknown_attribute' },
      { pointer: '/attributes/3/key', code: 'unknown_attribute' },
    ]);
  });

  it('reports the second and later occurrences of a key', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        attributes: [
          { key: 'name', required: true },
          { key: 'phone', required: false },
          { key: 'name', required: false },
          { key: 'name', required: true },
        ],
      },
      context,
    );
    expect(errors).toEqual([
      { pointer: '/attributes/2/key', code: 'duplicate_attribute' },
      { pointer: '/attributes/3/key', code: 'duplicate_attribute' },
    ]);
  });

  it('reports a config with no required attribute', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        attributes: [
          { key: 'name', required: false },
          { key: 'phone', required: false },
        ],
      },
      context,
    );
    expect(errors).toEqual([{ pointer: '/attributes', code: 'no_required_attribute' }]);
  });

  it('reports an empty attribute list as having no required attribute', () => {
    expect(checkVerificationConfig({ ...config, attributes: [] }, context)).toEqual([
      { pointer: '/attributes', code: 'no_required_attribute' },
    ]);
  });

  it('reports a settings key the type does not have, at the key', () => {
    expect(checkVerificationConfig({ ...config, settings: { level: 'basic' } }, context)).toEqual([
      { pointer: '/settings/level', code: 'invalid_settings' },
    ]);
  });

  it('reports a settings value of the wrong shape, at the field', () => {
    expect(
      checkVerificationConfig({ ...config, settings: { credential_template: '' } }, context),
    ).toEqual([{ pointer: '/settings/credential_template', code: 'invalid_settings' }]);
    expect(
      checkVerificationConfig({ ...config, settings: { credential_provider: 7 } }, context),
    ).toEqual([{ pointer: '/settings/credential_provider', code: 'invalid_settings' }]);
  });

  it('escapes a settings key in the pointer', () => {
    expect(checkVerificationConfig({ ...config, settings: { 'a/b~c': 1 } }, context)).toEqual([
      { pointer: '/settings/a~1b~0c', code: 'invalid_settings' },
    ]);
  });

  it('reports a provider that is not in the list', () => {
    expect(
      checkVerificationConfig({ ...config, settings: { credential_provider: 'other' } }, context),
    ).toEqual([{ pointer: '/settings/credential_provider', code: 'unknown_credential_provider' }]);
  });

  it('reports any provider when the list is empty', () => {
    expect(checkVerificationConfig(config, { ...context, credentialProviders: [] })).toEqual([
      { pointer: '/settings/credential_provider', code: 'unknown_credential_provider' },
    ]);
  });

  it('accepts a template with no provider when the list is empty', () => {
    expect(
      checkVerificationConfig(
        { ...config, settings: { credential_template: 't1' } },
        { ...context, credentialProviders: [] },
      ),
    ).toEqual([]);
  });

  it('reports settings errors together with scope errors', () => {
    const errors = checkVerificationConfig(
      { ...config, profile_type: 'employer', settings: { credential_provider: 'other' } },
      context,
    );
    expect(errors).toEqual([
      { pointer: '/profile_type', code: 'unknown_profile_type' },
      { pointer: '/settings/credential_provider', code: 'unknown_credential_provider' },
    ]);
  });

  it('reports every broken rule of one config', () => {
    const errors = checkVerificationConfig(
      {
        ...config,
        attributes: [
          { key: 'ghost', required: false },
          { key: 'name', required: false },
          { key: 'name', required: false },
        ],
        settings: { level: 'basic' },
      },
      context,
    );
    expect(errors).toEqual([
      { pointer: '/attributes/0/key', code: 'unknown_attribute' },
      { pointer: '/attributes/2/key', code: 'duplicate_attribute' },
      { pointer: '/attributes', code: 'no_required_attribute' },
      { pointer: '/settings/level', code: 'invalid_settings' },
    ]);
  });
});

describe('unknownAttributeKeys', () => {
  it('returns the keys the schema does not have, in config order', () => {
    const attributes = [
      { key: 'zeta', required: false },
      { key: 'name', required: true },
      { key: 'alpha', required: true },
    ];
    expect(unknownAttributeKeys(attributes, ['name', 'phone'])).toEqual(['zeta', 'alpha']);
  });

  it('returns an empty list when the schema has every key', () => {
    expect(unknownAttributeKeys(config.attributes, ['location', 'phone', 'name'])).toEqual([]);
  });

  it('returns every key when the schema has none', () => {
    expect(unknownAttributeKeys(config.attributes, [])).toEqual(['name', 'phone', 'location']);
  });

  it('returns an empty list for an empty config', () => {
    expect(unknownAttributeKeys([], ['name'])).toEqual([]);
  });
});
