/**
 * Shapes and pure helpers for the VC config pages of the console's
 * Verification settings (`apps/web`). No reads, so it is unit-tested directly
 * and safe to import in a client component.
 *
 * @module apps/web/src/lib/verification-configs
 */

import type { z } from 'zod';
import {
  CreateVerificationConfigInputSchema,
  checkVerificationConfig,
  type ConfigAttribute,
  type UpdateVerificationConfigInputSchema,
  type VerificationConfigErrorCode,
} from '@aggregator-dpg/network-config/verification-config';
import { errorKey, type ConsoleError, type ProblemFieldError } from './console-client';
import type { ProfileItemType } from './profile-type-attributes';

/** The config type these pages manage. */
export const VC_CONFIG_TYPE = 'vc';

/** Path of the Verification settings page. */
export const VC_SETTINGS_PATH = '/console/settings/verification';

/** Path of the VC config editor. */
export const VC_EDITOR_PATH = `${VC_SETTINGS_PATH}/vc/edit`;

/** BFF path of the VC config mutations; update and retire add the config id. */
export const VC_CONFIG_BFF_PATH = '/api/console/instance/verification/configs';

/** One saved verification config, as the pages use it. */
export interface VerificationConfig {
  id: string;
  profileType: string;
  schemaVersion: string;
  name: string;
  description: string | null;
  /** The attributes in the order the API returns them. */
  attributes: readonly ConfigAttribute[];
  credentialProvider: string | null;
  credentialTemplate: string | null;
  status: 'active' | 'retired';
  /** Keys the config names that the schema does not have. */
  unknownKeys: readonly string[];
  /** Goes up by one on every change. The `If-Match` value is built from it. */
  version: number;
  updatedAt: string | null;
  retiredAt: string | null;
}

/** The profile type and schema version one config belongs to. */
export interface ConfigScope {
  profileType: string;
  schemaVersion: string;
}

/**
 * Builds the `If-Match` value of a config.
 *
 * @param version - The config's `version`.
 * @returns The quoted version number, which is the config's ETag.
 */
export function etagOf(version: number): string {
  return `"${version}"`;
}

/**
 * Builds the link to the VC Config tab of one profile type and schema version.
 *
 * @param type - The profile type id.
 * @param item - The schema version.
 */
export function vcTabHref(type: string, item: string): string {
  return `${VC_SETTINGS_PATH}?${new URLSearchParams({ tab: VC_CONFIG_TYPE, type, item }).toString()}`;
}

/** The query of the editor page. */
export interface VcEditorQuery {
  /** The profile type id. */
  type: string;
  /** The schema version. */
  item: string;
  /** Id of the config to edit. */
  config?: string;
  /** Id of the config to copy into a new one. */
  copy?: string;
}

/**
 * Builds the link to the editor.
 *
 * @param query - The scope, and the config to edit or copy when there is one.
 */
export function vcEditorHref(query: VcEditorQuery): string {
  const params = new URLSearchParams({ type: query.type, item: query.item });
  if (query.config !== undefined) params.set('config', query.config);
  if (query.copy !== undefined) params.set('copy', query.copy);
  return `${VC_EDITOR_PATH}?${params.toString()}`;
}

/**
 * Lists the attribute keys of a schema version, in display order.
 *
 * @param itemType - The schema version.
 */
export function schemaKeysOf(itemType: ProfileItemType): string[] {
  return itemType.sections.flatMap((section) => section.attributes.map((a) => a.key));
}

/** An attribute's part in a config. */
export type ConfigAttributeRole = 'required' | 'optional' | 'none';

/**
 * Says what part an attribute has in a config.
 *
 * @param config - The config.
 * @param key - The attribute key.
 * @returns `required`, `optional` (in the config, not required) or `none`.
 */
export function configAttributeRole(
  config: Pick<VerificationConfig, 'attributes'>,
  key: string,
): ConfigAttributeRole {
  const found = config.attributes.find((a) => a.key === key);
  if (!found) return 'none';
  return found.required ? 'required' : 'optional';
}

/** How a config's attributes match a schema version. */
export interface ConfigCounts {
  /** Attributes of the schema. */
  total: number;
  /** Schema attributes the config holds. */
  included: number;
  /** Schema attributes the config requires. */
  required: number;
}

/**
 * Counts the schema attributes a config holds and requires.
 *
 * @param config - The config.
 * @param itemType - The schema version shown.
 * @returns The counts; config keys the schema lacks are left out.
 */
export function configCounts(
  config: Pick<VerificationConfig, 'attributes'>,
  itemType: ProfileItemType,
): ConfigCounts {
  const roles = schemaKeysOf(itemType).map((key) => configAttributeRole(config, key));
  return {
    total: roles.length,
    included: roles.filter((role) => role !== 'none').length,
    required: roles.filter((role) => role === 'required').length,
  };
}

/** The values the editor holds. */
export interface ConfigEditorState {
  name: string;
  description: string;
  /** The credential provider key; empty for none. */
  provider: string;
  /** The credential template; empty for none. */
  template: string;
  /** The included attributes by key; the value says whether the attribute is required. */
  attributes: Readonly<Record<string, boolean>>;
}

/**
 * Builds the editor's starting values.
 *
 * @param source - The config to edit or copy; null for a new config.
 * @param schemaKeys - The attribute keys of the schema version being edited.
 * @returns The values; source attributes the schema lacks are left out.
 */
export function editorStateOf(
  source: VerificationConfig | null,
  schemaKeys: readonly string[],
): ConfigEditorState {
  const known = new Set(schemaKeys);
  return {
    name: source?.name ?? '',
    description: source?.description ?? '',
    provider: source?.credentialProvider ?? '',
    template: source?.credentialTemplate ?? '',
    attributes: Object.fromEntries(
      (source?.attributes ?? []).filter((a) => known.has(a.key)).map((a) => [a.key, a.required]),
    ),
  };
}

/** The included attributes of the editor, in schema order. */
function attributesOf(state: ConfigEditorState, schemaKeys: readonly string[]): ConfigAttribute[] {
  return schemaKeys.flatMap((key) => {
    const required = Object.hasOwn(state.attributes, key) ? state.attributes[key] : undefined;
    return required === undefined ? [] : [{ key, required }];
  });
}

/** The `settings` of a `vc` config, as sent to the API. */
type VcSettingsBody = {
  credential_provider?: string;
  credential_template?: string;
};

/** The settings the editor holds; blank values are left out. */
function settingsOf(state: ConfigEditorState): VcSettingsBody {
  const provider = state.provider.trim();
  const template = state.template.trim();
  return {
    ...(provider ? { credential_provider: provider } : {}),
    ...(template ? { credential_template: template } : {}),
  };
}

/** What a credential provider can be enabled for, in display order. */
export const PROVIDER_USES = ['verification', 'vc'] as const;
export type ProviderUse = (typeof PROVIDER_USES)[number];

/** One credential provider of the instance and whether it is enabled for each use. */
export type ProviderUses = { key: string } & Record<ProviderUse, boolean>;

/**
 * The credential provider keys the instance allows. Empty when it has none.
 * Null when the list could not be read. In both cases the settings of a
 * config are not edited and not sent, so the saved values stay.
 */
export type AllowedProviders = readonly string[] | null;

/** The body of a create request. */
export type CreateConfigBody = z.input<typeof CreateVerificationConfigInputSchema>;

/** The body of an update request. */
export type UpdateConfigBody = z.input<typeof UpdateVerificationConfigInputSchema>;

/**
 * Builds the body of a create request from the editor's values.
 *
 * @param scope - The profile type and schema version.
 * @param state - The editor's values.
 * @param schemaKeys - The attribute keys of the schema version, in display order.
 * @param providers - The credential provider keys the instance allows; null when they could not be read.
 * @returns The body. `settings` is sent only when the provider list was read, the instance has providers and a value is set.
 */
export function createBody(
  scope: ConfigScope,
  state: ConfigEditorState,
  schemaKeys: readonly string[],
  providers: AllowedProviders,
): CreateConfigBody {
  const description = state.description.trim();
  const settings = providers && providers.length > 0 ? settingsOf(state) : {};
  return {
    config_type: VC_CONFIG_TYPE,
    profile_type: scope.profileType,
    schema_version: scope.schemaVersion,
    name: state.name.trim(),
    ...(description ? { description } : {}),
    attributes: attributesOf(state, schemaKeys),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
  };
}

/** Whether a config holds exactly these attributes with the same required flags, in any order. */
function sameAttributes(
  saved: readonly ConfigAttribute[],
  next: readonly ConfigAttribute[],
): boolean {
  if (saved.length !== next.length) return false;
  const flags = new Map(saved.map((a) => [a.key, a.required]));
  return next.every((a) => flags.get(a.key) === a.required);
}

/**
 * The settings keys whose editor value differs from the saved config.
 *
 * The API keeps a key that is not sent and removes a key sent as `null`.
 */
function changedSettings(
  saved: VerificationConfig,
  state: ConfigEditorState,
): Record<string, string | null> {
  const provider = state.provider.trim() || null;
  const template = state.template.trim() || null;
  return {
    ...(provider === saved.credentialProvider ? {} : { credential_provider: provider }),
    ...(template === saved.credentialTemplate ? {} : { credential_template: template }),
  };
}

/**
 * Builds the body of an update request: only the fields that differ from the saved config.
 *
 * @param saved - The config as last read.
 * @param state - The editor's values.
 * @param schemaKeys - The attribute keys of the schema version, in display order.
 * @param providers - The credential provider keys the instance allows; null when they could not be read.
 * @returns The changed fields; empty when nothing changed. `settings` holds only the changed keys, `null` for a cleared one, and is sent only when the instance has providers; otherwise the saved provider and template stay.
 */
export function updateBody(
  saved: VerificationConfig,
  state: ConfigEditorState,
  schemaKeys: readonly string[],
  providers: AllowedProviders,
): UpdateConfigBody {
  const name = state.name.trim();
  const description = state.description.trim() || null;
  const attributes = attributesOf(state, schemaKeys);
  const settings = providers !== null && providers.length > 0 ? changedSettings(saved, state) : {};
  return {
    ...(name === saved.name ? {} : { name }),
    ...(description === saved.description ? {} : { description }),
    ...(sameAttributes(saved.attributes, attributes) ? {} : { attributes }),
    ...(Object.keys(settings).length > 0 ? { settings } : {}),
  };
}

/** The editor fields a message can sit under. */
export type ConfigField = 'name' | 'description' | 'provider' | 'template' | 'attributes';

/**
 * The problems of a config, placed on the editor. Every value is a message
 * key under `console.settings.vc_config.errors`.
 */
export interface ConfigIssues {
  fields: Partial<Record<ConfigField, string>>;
  /** Problems of one attribute, by attribute key. */
  rows: Record<string, string>;
  /** Problems with no field of their own. */
  form: string[];
}

/** The message key of a problem whose code has no wording of its own. */
const INVALID_KEY = 'invalid';

/** The field error codes that have their own message. */
const KNOWN_CODES: ReadonlySet<string> = new Set<VerificationConfigErrorCode>([
  'unknown_profile_type',
  'unknown_schema_version',
  'unknown_attribute',
  'duplicate_attribute',
  'no_required_attribute',
  'invalid_settings',
  'unknown_credential_provider',
]);

/** The editor field of each JSON Pointer that names one. */
const POINTER_FIELDS: Readonly<Record<string, ConfigField>> = {
  '/name': 'name',
  '/description': 'description',
  '/attributes': 'attributes',
  '/settings/credential_provider': 'provider',
  '/settings/credential_template': 'template',
};

/** Matches the pointer of one attribute entry, with or without `/key` or `/required`. */
const ATTRIBUTE_POINTER_RE = /^\/attributes\/(\d+)(?:\/(?:key|required))?$/;

/**
 * Places field errors on the editor's fields and attribute rows.
 *
 * @param errors - The errors, each with the JSON Pointer of its field.
 * @param sent - The attributes of the checked body, in the order sent.
 * @returns The placed problems; an error with no field of its own goes to `form`.
 */
export function mapFieldErrors(
  errors: readonly ProblemFieldError[],
  sent: readonly Pick<ConfigAttribute, 'key'>[],
): ConfigIssues {
  const issues: ConfigIssues = { fields: {}, rows: {}, form: [] };
  for (const error of errors) {
    const key = KNOWN_CODES.has(error.code) ? error.code : INVALID_KEY;
    const field = Object.hasOwn(POINTER_FIELDS, error.pointer)
      ? POINTER_FIELDS[error.pointer]
      : undefined;
    const row = sent[Number(ATTRIBUTE_POINTER_RE.exec(error.pointer)?.[1] ?? -1)]?.key;
    if (field !== undefined) issues.fields[field] ??= key;
    else if (row !== undefined) issues.rows[row] ??= key;
    else issues.form.push(key);
  }
  return issues;
}

/** The message key of each shape problem the editor words, by field and Zod issue code. */
const SHAPE_KEYS: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  name: { too_small: 'name_required', too_big: 'name_too_long' },
  description: { too_big: 'description_too_long' },
  attributes: { too_small: 'none_included', too_big: 'too_many_attributes' },
};

/** The editor fields the shape check reports on. */
const SHAPE_FIELDS = ['name', 'description', 'attributes'] as const;

/**
 * Checks the editor's values with the rules the API applies on a write.
 *
 * @param scope - The profile type and schema version.
 * @param state - The editor's values.
 * @param schemaKeys - The attribute keys of the schema version, in display order.
 * @param providers - The credential provider keys the instance allows; null when they could not be read.
 * @param saved - The config being edited; null or absent for a new config. Its provider is accepted while unchanged, because an update does not send it.
 * @returns The problems, placed on the editor; all parts are empty for a valid config.
 */
export function checkEditorState(
  scope: ConfigScope,
  state: ConfigEditorState,
  schemaKeys: readonly string[],
  providers: AllowedProviders,
  saved?: VerificationConfig | null,
): ConfigIssues {
  const body = createBody(scope, state, schemaKeys, providers);
  const issues = mapFieldErrors(
    checkVerificationConfig(
      {
        config_type: VC_CONFIG_TYPE,
        profile_type: scope.profileType,
        schema_version: scope.schemaVersion,
        attributes: body.attributes,
        settings: body.settings ?? {},
      },
      {
        profileTypes: { [scope.profileType]: { [scope.schemaVersion]: schemaKeys } },
        credentialProviders: [
          ...(providers ?? []),
          ...(saved?.credentialProvider ? [saved.credentialProvider] : []),
        ],
      },
    ),
    body.attributes,
  );
  const parsed = CreateVerificationConfigInputSchema.safeParse(body);
  if (parsed.success) return issues;
  for (const issue of parsed.error.issues) {
    const field = SHAPE_FIELDS.find((name) => name === issue.path[0]);
    const key = field && issue.path.length === 1 ? SHAPE_KEYS[field]?.[issue.code] : undefined;
    // A shape problem replaces a content problem of the same field: it is the first to fix.
    if (field && key) issues.fields[field] = key;
    else issues.form.push(INVALID_KEY);
  }
  return issues;
}

/** Whether a check found nothing. */
export function hasNoIssues(issues: ConfigIssues): boolean {
  return (
    Object.keys(issues.fields).length === 0 &&
    Object.keys(issues.rows).length === 0 &&
    issues.form.length === 0
  );
}

/** Message keys under `console.settings.vc_config.errors` for the API's config error codes. */
const CONFIG_CODE_KEYS: Readonly<Record<string, string>> = {
  verification_config_duplicate: 'duplicate',
  verification_config_exists: 'exists',
  verification_config_retired: 'retired',
  verification_config_not_found: 'not_found',
};

/** The text to show for a failed save or retire. */
export interface SaveFailure {
  /** A message key under `console`. */
  key: string;
  /** True when the config changed elsewhere and the page should offer a reload. */
  reload: boolean;
}

/**
 * Picks the message for a failed create, update or retire.
 *
 * @param result - The failed call.
 * @returns The message key, and whether to offer a reload (`412`).
 */
export function saveFailure(result: { status: number; error: ConsoleError }): SaveFailure {
  const prefix = 'settings.vc_config.errors';
  if (result.status === 412) return { key: `${prefix}.conflict`, reload: true };
  const byCode = CONFIG_CODE_KEYS[(result.error.code ?? '').toLowerCase()];
  return { key: byCode ? `${prefix}.${byCode}` : errorKey(result), reload: false };
}
