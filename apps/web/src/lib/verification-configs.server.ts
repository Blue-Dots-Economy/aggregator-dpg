/**
 * Reads the verification configs for the console's VC Config pages
 * (`apps/web`). Server-only.
 *
 * @module apps/web/src/lib/verification-configs.server
 */

import { notFound } from 'next/navigation';
import { z } from 'zod';
import {
  consoleReadOptional,
  consoleReadOutcome,
  type ConsoleReadOutcome,
} from './console-api.server';
import { requireNetworkAdminPage } from './instance-settings.server';
import type { ProfileItemType, ProfileType } from './profile-type-attributes';
import { listOf, readProfileTypes } from './profile-type-attributes.server';
import {
  VC_CONFIG_TYPE,
  type ConfigScope,
  type ProviderUses,
  type VerificationConfig,
} from './verification-configs';

/** Upstream path of the verification config routes. */
const CONFIGS_PATH = '/v1/instance/verification/configs';

const text = z.string().nullish().catch(undefined);

/**
 * One config record of the API. The id, scope, name, status and version are
 * required; any other field that is missing or malformed reads as not set.
 */
const ConfigRecordSchema = z.object({
  config_id: z.string().min(1),
  profile_type: z.string().min(1),
  schema_version: z.string().min(1),
  name: z.string(),
  description: text,
  attributes: listOf(z.object({ key: z.string().min(1), required: z.boolean().catch(false) })),
  settings: z
    .object({ credential_provider: text, credential_template: text })
    .optional()
    .catch(undefined),
  status: z.enum(['active', 'retired']),
  unknown_keys: listOf(z.string()),
  version: z.number().int(),
  updated_at: text,
  retired_at: text,
});

/** Body of the list route. A malformed record is dropped and the rest stay. */
const ConfigPageSchema = z.object({ data: listOf(ConfigRecordSchema) });

/**
 * The part of `GET /v1/instance/settings` these pages read. A missing or
 * malformed list reads as not set; `credential_providers` holds the keys a VC
 * config may name, `providers` every provider with its uses.
 */
const ProviderSettingsSchema = z.object({
  verification: z
    .object({
      credential_providers: z.array(z.string()).optional().catch(undefined),
      providers: z
        .array(z.object({ key: z.string(), uses: z.array(z.string()) }))
        .optional()
        .catch(undefined),
    })
    .optional()
    .catch(undefined),
});

/** Maps an API record to the shape the pages use. */
function configOf(record: z.infer<typeof ConfigRecordSchema>): VerificationConfig {
  return {
    id: record.config_id,
    profileType: record.profile_type,
    schemaVersion: record.schema_version,
    name: record.name,
    description: record.description ?? null,
    attributes: record.attributes,
    credentialProvider: record.settings?.credential_provider ?? null,
    credentialTemplate: record.settings?.credential_template ?? null,
    status: record.status,
    unknownKeys: record.unknown_keys,
    version: record.version,
    updatedAt: record.updated_at ?? null,
    retiredAt: record.retired_at ?? null,
  };
}

/** Which configs a list read returns. */
export interface VerificationConfigQuery {
  profileType: string;
  /** Absent reads the configs of every schema version of the profile type. */
  schemaVersion?: string;
  status: 'active' | 'retired' | 'all';
}

/**
 * Reads the VC configs of one profile type, of one schema version or of all.
 *
 * @param query - The profile type, the schema version when one is wanted, and the status.
 * @returns The first page of configs, newest first, or null when the read failed.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readVerificationConfigs(
  query: VerificationConfigQuery,
): Promise<VerificationConfig[] | null> {
  await requireNetworkAdminPage();
  const search = new URLSearchParams({
    config_type: VC_CONFIG_TYPE,
    profile_type: query.profileType,
    ...(query.schemaVersion === undefined ? {} : { schema_version: query.schemaVersion }),
    status: query.status,
  });
  const page = await consoleReadOptional(
    `${CONFIGS_PATH}/list?${search.toString()}`,
    ConfigPageSchema,
  );
  return page ? page.data.map((record) => configOf(record)) : null;
}

/**
 * Reads one config by id. A retired config can be read.
 *
 * @param id - The config id.
 * @returns The config; `not_found` when the id is not a UUID or the config does not exist; `failed` when the read failed for another reason.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readVerificationConfig(
  id: string,
): Promise<ConsoleReadOutcome<VerificationConfig>> {
  await requireNetworkAdminPage();
  if (!z.guid().safeParse(id).success) return { kind: 'not_found' };
  const outcome = await consoleReadOutcome(`${CONFIGS_PATH}/read/${id}`, ConfigRecordSchema);
  return outcome.kind === 'ok' ? { kind: 'ok', data: configOf(outcome.data) } : outcome;
}

/**
 * Reads the credential provider keys the instance allows.
 *
 * @returns The keys; empty only when the API sends an empty list; null when the read failed or the response has no valid list, so neither is taken for "no providers".
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readCredentialProviders(): Promise<string[] | null> {
  await requireNetworkAdminPage();
  const body = await consoleReadOptional('/v1/instance/settings', ProviderSettingsSchema);
  return body?.verification?.credential_providers ?? null;
}

/**
 * Reads the credential providers of the instance and what each is enabled for.
 *
 * @returns The providers in the API's order; empty only when the API sends an empty list; null when the read failed or the response has no valid list.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readProviderUses(): Promise<ProviderUses[] | null> {
  await requireNetworkAdminPage();
  const body = await consoleReadOptional('/v1/instance/settings', ProviderSettingsSchema);
  const providers = body?.verification?.providers;
  if (!providers) return null;
  return providers.map(({ key, uses }) => ({
    key,
    verification: uses.includes('verification'),
    vc: uses.includes('vc'),
  }));
}

/** The configs the VC Config tab shows for one scope. */
export interface VcTabConfigs {
  /** The config in use; null when the scope has none. */
  active: VerificationConfig | null;
  /** The retired configs, newest first; empty when their read failed. */
  retired: VerificationConfig[];
  /**
   * The active configs of the profile type's other schema versions, which a
   * new config can start from. Read only while the scope has no active
   * config; empty otherwise and when their read failed.
   */
  copySources: VerificationConfig[];
}

/**
 * Reads what the VC Config tab shows for one profile type and schema version.
 *
 * @param scope - The profile type and schema version.
 * @returns The active config, the retired ones and the configs to copy from, or null when the active config could not be read.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readVcTabConfigs(scope: ConfigScope): Promise<VcTabConfigs | null> {
  await requireNetworkAdminPage();
  const [active, retired] = await Promise.all([
    readVerificationConfigs({ ...scope, status: 'active' }),
    readVerificationConfigs({ ...scope, status: 'retired' }),
  ]);
  if (!active) return null;
  const current = active[0] ?? null;
  const others = current
    ? []
    : await readVerificationConfigs({ profileType: scope.profileType, status: 'active' });
  return {
    active: current,
    retired: retired ?? [],
    copySources: (others ?? []).filter((c) => c.schemaVersion !== scope.schemaVersion),
  };
}

/** The query of the editor page. `config` and `copy` cannot both be set. */
const EditorQuerySchema = z
  .object({
    type: z.string().min(1),
    item: z.string().min(1),
    config: z.guid().optional(),
    copy: z.guid().optional(),
  })
  .refine((query) => query.config === undefined || query.copy === undefined);

/** What the editor page renders. */
export interface VcConfigEditorData {
  profileType: ProfileType;
  itemType: ProfileItemType;
  mode: 'create' | 'edit' | 'copy';
  /** The config to edit or copy; null for a new config. */
  source: VerificationConfig | null;
  /** The credential provider keys the instance allows; null when they could not be read. */
  providers: string[] | null;
}

/**
 * Checks the editor page's query and reads what the editor needs.
 *
 * @param query - The page's search params, unchecked.
 * @returns The editor's data, or null when the profile types, or the config to edit or copy, could not be read.
 * @throws Navigation (`notFound`) for a caller who is not the network admin, a query that is not valid, an unknown profile type or schema version, a config the API does not have, a config to edit that is retired or of another scope, and a config to copy of another profile type.
 */
export async function loadVcConfigEditor(query: unknown): Promise<VcConfigEditorData | null> {
  await requireNetworkAdminPage();
  const parsed = EditorQuerySchema.safeParse(query);
  if (!parsed.success) notFound();
  const { type, item, config, copy } = parsed.data;
  const sourceId = config ?? copy;
  const [profileTypes, providers, read] = await Promise.all([
    readProfileTypes(),
    readCredentialProviders(),
    sourceId === undefined ? null : readVerificationConfig(sourceId),
  ]);
  if (!profileTypes) return null;
  const profileType = profileTypes.find((p) => p.domain === type);
  const itemType = profileType?.itemTypes.find((i) => i.itemType === item);
  if (!profileType || !itemType) notFound();
  if (read?.kind === 'not_found') notFound();
  if (read?.kind === 'failed') return null;
  const source = read?.data ?? null;
  if (source && source.profileType !== type) notFound();
  const editable = source?.status === 'active' && source.schemaVersion === item;
  if (config !== undefined && !editable) notFound();
  const mode = config !== undefined ? 'edit' : copy !== undefined ? 'copy' : 'create';
  return { profileType, itemType, mode, source, providers };
}
