/**
 * Reads the attributes of each profile type for the console's Settings pages
 * (`apps/web`). Server-only.
 *
 * @module apps/web/src/lib/profile-type-attributes.server
 */

import { z } from 'zod';
import { consoleReadOptional } from './console-api.server';
import { requireNetworkAdminPage } from './instance-settings.server';
import type { AttributeConfig, ProfileType } from './profile-type-attributes';

/**
 * A list that keeps its valid entries. One malformed entry is dropped and the
 * rest stay; a value that is not a list reads as empty.
 */
function listOf<S extends z.ZodType>(entry: S) {
  return z
    .array(z.unknown())
    .catch([])
    .transform((entries) =>
      entries.flatMap((raw) => {
        const parsed = entry.safeParse(raw);
        return parsed.success ? [parsed.data] : [];
      }),
    );
}

const text = z.string().nullish().catch(undefined);
const flag = z.boolean().catch(false);

const AttributeSchema = z.object({
  key: z.string().min(1),
  label: text,
  description: text,
  type: z.string().catch('other'),
  list: flag,
  required: flag,
  private: flag,
  conditional: flag,
  allowed_values: listOf(z.string()),
  rules: listOf(z.object({ rule: z.string(), value: z.string() })),
});

/** A verification or credential block; a missing or malformed one reads as not configured. */
const ConfigSchema = z
  .object({
    configured: flag,
    enabled: flag,
    level: text,
    bulk_upload_confirmation: text,
    required: listOf(z.string()),
    optional: listOf(z.string()),
  })
  .optional()
  .catch(undefined);

/** Maps a config block to the shape the pages use. */
function configOf(block: z.infer<typeof ConfigSchema>): AttributeConfig {
  return {
    configured: block?.configured ?? false,
    enabled: block?.enabled ?? false,
    level: block?.level ?? null,
    bulkUploadConfirmation: block?.bulk_upload_confirmation ?? null,
    required: block?.required ?? [],
    optional: block?.optional ?? [],
  };
}

const ItemTypeSchema = z.object({
  item_type: z.string().min(1),
  title: text,
  default: flag,
  sections: listOf(z.object({ title: text, attributes: listOf(AttributeSchema) })),
});

/** Body of `GET /v1/instance/profile-types`. Only `domain`, `item_type` and `key` are required. */
const ProfileTypesSchema = z.object({
  profile_types: listOf(
    z.object({
      domain: z.string().min(1),
      plural_label: text,
      verification: ConfigSchema,
      vc: ConfigSchema,
      item_types: listOf(ItemTypeSchema),
    }),
  ),
});

/**
 * Reads the profile types with their attributes.
 *
 * @returns The profile types in configuration order, or null when the read failed.
 * @throws Navigation (`notFound`) for a caller who is not the network admin.
 */
export async function readProfileTypes(): Promise<ProfileType[] | null> {
  await requireNetworkAdminPage();
  const body = await consoleReadOptional('/v1/instance/profile-types', ProfileTypesSchema);
  if (!body) return null;
  return body.profile_types.map((p) => ({
    domain: p.domain,
    label: p.plural_label ?? p.domain,
    verification: configOf(p.verification),
    vc: configOf(p.vc),
    itemTypes: p.item_types.map((i) => ({
      itemType: i.item_type,
      title: i.title ?? null,
      isDefault: i.default,
      sections: i.sections.map((s) => ({
        title: s.title ?? null,
        attributes: s.attributes.map((a) => ({
          key: a.key,
          label: a.label ?? a.key,
          description: a.description ?? undefined,
          type: a.type,
          list: a.list,
          required: a.required,
          private: a.private,
          conditional: a.conditional,
          allowedValues: a.allowed_values,
          rules: a.rules,
        })),
      })),
    })),
  }));
}
