/**
 * The shape and the content rules of a verification config
 * (`@aggregator-dpg/network-config`).
 *
 * A verification config names the attributes of one profile type and schema
 * version that take part in a feature such as credentials, and which of them
 * are required. The API checks every write with these rules and the console
 * uses the same rules for its form checks. This module imports nothing that
 * needs Node, so a browser bundle can include it.
 *
 * @module @aggregator-dpg/network-config/verification-config
 */

import { z } from 'zod';

/** The kinds of verification config. `vc` is the config of a verifiable credential. */
export const VERIFICATION_CONFIG_TYPES = ['vc'] as const;
export type VerificationConfigType = (typeof VERIFICATION_CONFIG_TYPES)[number];

/** The states of a saved config. A retired config is kept and is not used. */
export const VERIFICATION_CONFIG_STATUSES = ['active', 'retired'] as const;
export type VerificationConfigStatus = (typeof VERIFICATION_CONFIG_STATUSES)[number];

/** Most attributes one config can hold; above the attribute count of any profile type schema. */
export const MAX_CONFIG_ATTRIBUTES = 200;

/** Longest config name, sized to fit one line of the console's summary card. */
export const CONFIG_NAME_MAX_LENGTH = 80;

/** Longest config description, sized for a short paragraph. */
export const CONFIG_DESCRIPTION_MAX_LENGTH = 500;

/** One attribute of a config: its key in the profile type schema and whether it is required. */
export const ConfigAttributeSchema = z.strictObject({
  key: z.string().min(1),
  required: z.boolean(),
});
export type ConfigAttribute = z.infer<typeof ConfigAttributeSchema>;

/**
 * The settings of a `vc` config.
 *
 * `credential_provider` is the key of the provider that issues with this
 * config. `credential_template` is the provider's template or credential type.
 */
export const VcSettingsSchema = z.strictObject({
  credential_provider: z.string().min(1).optional(),
  credential_template: z.string().min(1).optional(),
});
export type VcSettings = z.infer<typeof VcSettingsSchema>;

/** The settings schema of each config type. A new type needs one entry here. */
const SETTINGS_SCHEMAS = {
  vc: VcSettingsSchema,
} satisfies Record<VerificationConfigType, z.ZodType>;

/**
 * Returns the schema that the `settings` of a config of this type must match.
 *
 * @param configType - The config's type.
 * @returns The strict Zod schema of that type's settings.
 */
export function settingsSchemaFor(
  configType: VerificationConfigType,
): (typeof SETTINGS_SCHEMAS)[VerificationConfigType] {
  return SETTINGS_SCHEMAS[configType];
}

const nameSchema = z.string().trim().min(1).max(CONFIG_NAME_MAX_LENGTH);
const descriptionSchema = z.string().max(CONFIG_DESCRIPTION_MAX_LENGTH).nullable();
const attributesSchema = z.array(ConfigAttributeSchema).min(1).max(MAX_CONFIG_ATTRIBUTES);
/** Any JSON object. `checkVerificationConfig` checks it against the type's schema. */
const settingsSchema = z.record(z.string(), z.unknown());

/**
 * Applies the `settings` of an update request to the stored settings.
 *
 * A key the patch does not have keeps its stored value. A key set to `null`
 * is removed. Any other value replaces the stored one.
 *
 * @param stored - The settings of the stored config.
 * @param patch - The `settings` of the update request.
 * @returns The settings to check and store.
 */
export function mergeSettings(
  stored: Readonly<Record<string, unknown>>,
  patch: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const merged: Record<string, unknown> = { ...stored };
  for (const [key, value] of Object.entries(patch)) {
    if (value === null) delete merged[key];
    else merged[key] = value;
  }
  return merged;
}

/**
 * The body of a create request.
 *
 * Unknown fields are rejected, so a client cannot send the fields the server
 * sets. `settings` is checked for its shape only; `checkVerificationConfig`
 * checks it against the config type.
 */
export const CreateVerificationConfigInputSchema = z.strictObject({
  config_type: z.enum(VERIFICATION_CONFIG_TYPES),
  profile_type: z.string().min(1),
  schema_version: z.string().min(1),
  name: nameSchema,
  description: descriptionSchema.optional(),
  attributes: attributesSchema,
  settings: settingsSchema.default({}),
});
export type CreateVerificationConfigInput = z.infer<typeof CreateVerificationConfigInputSchema>;

/**
 * The body of an update request.
 *
 * An absent field is not changed. `description: null` clears the description.
 * `attributes` replaces the stored list. `settings` is merged key by key: an
 * absent key is not changed and a `null` key is removed. At least one field
 * is needed, and unknown fields are rejected.
 */
export const UpdateVerificationConfigInputSchema = z
  .strictObject({
    name: nameSchema.optional(),
    description: descriptionSchema.optional(),
    attributes: attributesSchema.optional(),
    settings: settingsSchema.optional(),
  })
  .refine((body) => Object.values(body).some((value) => value !== undefined), {
    message: 'At least one field is needed.',
  });
export type UpdateVerificationConfigInput = z.infer<typeof UpdateVerificationConfigInputSchema>;

/** The parts of a config that `checkVerificationConfig` checks. */
export interface VerificationConfigContent {
  readonly config_type: VerificationConfigType;
  readonly profile_type: string;
  readonly schema_version: string;
  readonly attributes: readonly ConfigAttribute[];
  readonly settings: Readonly<Record<string, unknown>>;
}

/** What the instance has, for checking a config against it. */
export interface VerificationConfigContext {
  /** Attribute keys by profile type id, then by schema version. */
  readonly profileTypes: Readonly<Record<string, Readonly<Record<string, readonly string[]>>>>;
  /** Keys of the credential providers this instance allows. Empty when it has none. */
  readonly credentialProviders: readonly string[];
}

/** The rule a config breaks. */
export type VerificationConfigErrorCode =
  | 'unknown_profile_type'
  | 'unknown_schema_version'
  | 'unknown_attribute'
  | 'duplicate_attribute'
  | 'no_required_attribute'
  | 'invalid_settings'
  | 'unknown_credential_provider';

/** One broken rule. `pointer` is the JSON Pointer of the field, for example `/attributes/2/key`. */
export interface VerificationConfigFieldError {
  readonly pointer: string;
  readonly code: VerificationConfigErrorCode;
}

/**
 * Escapes one path segment for a JSON Pointer (RFC 6901).
 *
 * @param segment - The object key or array index.
 * @returns The segment with `~` and `/` escaped.
 */
export function pointerSegment(segment: PropertyKey): string {
  return String(segment).replaceAll('~', '~0').replaceAll('/', '~1');
}

/** Reads an own property, so a name such as `constructor` is not found on the prototype. */
function ownValue<T>(record: Readonly<Record<string, T>>, key: string): T | undefined {
  return Object.hasOwn(record, key) ? record[key] : undefined;
}

/** The schema-dependent errors: profile type, schema version and unknown keys. */
function scopeErrors(
  config: VerificationConfigContent,
  context: VerificationConfigContext,
): VerificationConfigFieldError[] {
  const versions = ownValue(context.profileTypes, config.profile_type);
  if (versions === undefined) {
    return [{ pointer: '/profile_type', code: 'unknown_profile_type' }];
  }
  const schemaKeys = ownValue(versions, config.schema_version);
  if (schemaKeys === undefined) {
    return [{ pointer: '/schema_version', code: 'unknown_schema_version' }];
  }
  const known = new Set(schemaKeys);
  return config.attributes.flatMap((attribute, index) =>
    known.has(attribute.key)
      ? []
      : [{ pointer: `/attributes/${index}/key`, code: 'unknown_attribute' } as const],
  );
}

/** The errors of the attribute list that need no schema: repeated keys and no required entry. */
function attributeListErrors(
  attributes: readonly ConfigAttribute[],
): VerificationConfigFieldError[] {
  const errors: VerificationConfigFieldError[] = [];
  const seen = new Set<string>();
  attributes.forEach((attribute, index) => {
    if (seen.has(attribute.key)) {
      errors.push({ pointer: `/attributes/${index}/key`, code: 'duplicate_attribute' });
    }
    seen.add(attribute.key);
  });
  if (!attributes.some((attribute) => attribute.required)) {
    errors.push({ pointer: '/attributes', code: 'no_required_attribute' });
  }
  return errors;
}

/** The settings errors: a shape the type does not allow, or a provider the instance does not have. */
function settingsErrors(
  config: VerificationConfigContent,
  context: VerificationConfigContext,
): VerificationConfigFieldError[] {
  const parsed = settingsSchemaFor(config.config_type).safeParse(config.settings);
  if (!parsed.success) {
    return parsed.error.issues.flatMap((issue) => {
      const path = issue.path.map((segment) => `/${pointerSegment(segment)}`).join('');
      // An unknown key is reported on the object that holds it; point at the key itself.
      const pointers =
        issue.code === 'unrecognized_keys'
          ? issue.keys.map((key) => `/settings${path}/${pointerSegment(key)}`)
          : [`/settings${path}`];
      return pointers.map((pointer) => ({ pointer, code: 'invalid_settings' }) as const);
    });
  }
  const provider = parsed.data.credential_provider;
  if (provider !== undefined && !context.credentialProviders.includes(provider)) {
    return [{ pointer: '/settings/credential_provider', code: 'unknown_credential_provider' }];
  }
  return [];
}

/**
 * Checks the content of a config against the instance's profile types and providers.
 *
 * Run it after the request body has passed its Zod schema. An unknown profile
 * type hides schema version and unknown-key errors, and an unknown schema
 * version hides unknown-key errors, because they cannot be judged. Repeated
 * keys, a missing required attribute and settings are always checked. With an
 * empty provider list, any provider value is unknown.
 *
 * @param config - The config's type, scope, attributes and settings.
 * @param context - The instance's profile type schemas and allowed provider keys.
 * @returns One entry per broken rule, in field order; empty when the config is valid.
 */
export function checkVerificationConfig(
  config: VerificationConfigContent,
  context: VerificationConfigContext,
): VerificationConfigFieldError[] {
  return [
    ...scopeErrors(config, context),
    ...attributeListErrors(config.attributes),
    ...settingsErrors(config, context),
  ];
}

/**
 * Lists the keys of a saved config that the schema does not have.
 *
 * A schema can lose an attribute after a config was saved. The read API
 * returns these keys so the console can show them.
 *
 * @param attributes - The config's attributes.
 * @param schemaKeys - The attribute keys of the config's schema version.
 * @returns The missing keys, in config order.
 */
export function unknownAttributeKeys(
  attributes: readonly ConfigAttribute[],
  schemaKeys: readonly string[],
): string[] {
  const known = new Set(schemaKeys);
  return attributes.flatMap((attribute) => (known.has(attribute.key) ? [] : [attribute.key]));
}
