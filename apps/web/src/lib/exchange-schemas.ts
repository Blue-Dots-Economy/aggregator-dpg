/**
 * Response shapes of the aggregator API's Exchange routes (`/v1/exchange/*`),
 * which return the Exchange Adapter's views unchanged.
 *
 * A Go list that is empty may arrive as `null`, so every list reads as `[]`.
 *
 * @module apps/web/src/lib/exchange-schemas
 */

import { z } from 'zod';

/** A string list; `null` or a missing list reads as empty. */
const StringList = z
  .array(z.string())
  .nullish()
  .transform((v) => v ?? []);

/** One of the other exchange's packs converted to one of our schemas. */
export const ExchangeMappingSchema = z.object({
  schemaPack: z.string(),
  mapTo: z.string(),
  mapping: z.string().optional(),
});
export type ExchangeMapping = z.infer<typeof ExchangeMappingSchema>;

const MappingList = z
  .array(ExchangeMappingSchema)
  .nullish()
  .transform((v) => v ?? []);

/** What changed in one version of a schema, by field path. */
export const SchemaDiffSchema = z.object({
  added: StringList,
  removed: StringList,
  retyped: z
    .array(z.object({ field: z.string(), from: z.string(), to: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
  requiredAdded: StringList,
});
export type SchemaDiff = z.infer<typeof SchemaDiffSchema>;

/**
 * The schema check of one pack we copy. `state` is `ok` or `paused`; `reason`
 * is `schema_changed` (with `diff` and `breaking`) or `failures` (`failed` of
 * `seen` records). `newerPacks` are newer versions the other exchange publishes.
 */
export const SchemaCheckSchema = z.object({
  schemaPack: z.string(),
  state: z.string(),
  reason: z.string().optional(),
  diff: z
    .object({ theirs: SchemaDiffSchema.optional(), ours: SchemaDiffSchema.optional() })
    .optional(),
  breaking: StringList,
  seen: z.number().optional(),
  failed: z.number().optional(),
  checkedAt: z.string(),
  newerPacks: StringList,
});
export type SchemaCheck = z.infer<typeof SchemaCheckSchema>;

/** A connected exchange. `source` is what we copy from it; `requester` is what it copies from us. */
export const ExchangeSchema = z.object({
  id: z.string(),
  name: z.string(),
  status: z.string(),
  source: StringList,
  requester: StringList,
  schemaMappings: MappingList,
  descriptorRevision: z.number().optional(),
  keyFingerprint: z.string().optional(),
  schemaChecks: z
    .array(SchemaCheckSchema)
    .nullish()
    .transform((v) => v ?? []),
});
export type Exchange = z.infer<typeof ExchangeSchema>;
export const ExchangeListSchema = z
  .array(ExchangeSchema)
  .nullish()
  .transform((v) => v ?? []);

/**
 * How we stand with another exchange: `status` is `active`, `suspended` or
 * `none`; `grantedPacks` are the packs it grants us; `pendingPacks` are the packs
 * of our pending requests to it. A preview with no `connection` reads as `none`.
 */
export const ExchangeConnectionSchema = z.object({
  status: z.string(),
  grantedPacks: StringList,
  pendingRequestId: z.string().optional(),
  pendingPacks: StringList,
});
export type ExchangeConnection = z.infer<typeof ExchangeConnectionSchema>;

/** Another exchange's verified descriptor, before connecting. */
export const ExchangePreviewSchema = z.object({
  id: z.string(),
  name: z.string(),
  operator: z.string(),
  status: z.string(),
  revision: z.number(),
  keyFingerprint: z.string(),
  schemaPacks: StringList,
  ageGatedDomains: StringList,
  operatingProfile: StringList,
  ownSchemas: StringList,
  connection: ExchangeConnectionSchema.nullish().transform(
    (v): ExchangeConnection => v ?? { status: 'none', grantedPacks: [], pendingPacks: [] },
  ),
});
export type ExchangePreview = z.infer<typeof ExchangePreviewSchema>;

/** A handshake request, sent or received. `state` is `pending`, `granted`, `denied`, `expired` or `withdrawn`. */
export const ExchangeRequestSchema = z.object({
  requestId: z.string(),
  peer: z.string(),
  direction: z.string(),
  state: z.string(),
  schemaPacks: StringList,
  grantedPacks: StringList,
  mappings: MappingList,
  issuedAt: z.string(),
  expiresAt: z.string(),
  deliveredAt: z.string().optional(),
  deliveryError: z.string().optional(),
});
export type ExchangeRequest = z.infer<typeof ExchangeRequestSchema>;
export const ExchangeRequestListSchema = z
  .array(ExchangeRequestSchema)
  .nullish()
  .transform((v) => v ?? []);

/** One recorded change to an exchange. */
export const ExchangeEventSchema = z.object({
  exchangeId: z.string(),
  requestId: z.string().optional(),
  action: z.string(),
  actor: z.string(),
  statusBefore: z.string().optional(),
  statusAfter: z.string().optional(),
  schemaPacks: z.array(z.string()).nullish(),
  result: z.string(),
  error: z.string().optional(),
  detail: z.string().optional(),
  time: z.string(),
});
export type ExchangeEvent = z.infer<typeof ExchangeEventSchema>;
export const ExchangeEventListSchema = z
  .array(ExchangeEventSchema)
  .nullish()
  .transform((v) => v ?? []);

/** The answer to suspend, resume and remove. `deleted` is the number of copied records removed. */
export const ExchangeActionResultSchema = z.object({
  status: z.string(),
  deleted: z.number().optional(),
});
export type ExchangeActionResult = z.infer<typeof ExchangeActionResultSchema>;

/** This exchange's own publishing state. `revision`, `issuedAt`, `projectionTtl` and `keyFingerprint` are absent until it is published. */
export const ExchangeSelfSchema = z.object({
  id: z.string(),
  name: z.string(),
  registered: z.boolean(),
  published: z.boolean(),
  revision: z.number().optional(),
  issuedAt: z.string().optional(),
  projectionTtl: z.number().optional(),
  keyFingerprint: z.string().optional(),
  schemaPacks: StringList,
  /** Item schemas that differ from what is published: `added`, `removed` or `changed`. */
  unpublished: z
    .array(z.object({ itemType: z.string(), pack: z.string(), change: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
  /** False when the Adapter could not work out what Publish would change. */
  changesKnown: z.boolean().default(false),
});
export type ExchangeSelf = z.infer<typeof ExchangeSelfSchema>;

/** The saved mapping of one pack, as text. `format` is `json` or `yaml`. */
export const ExchangeMappingContentSchema = z.object({
  schemaPack: z.string(),
  mapTo: z.string(),
  url: z.string(),
  format: z.string(),
  content: z.string(),
});
export type ExchangeMappingContent = z.infer<typeof ExchangeMappingContentSchema>;

/** A problem in a mapping; `line` is 1-based and present when the Adapter knows it. */
export const MappingProblemSchema = z.object({
  message: z.string(),
  line: z.number().optional(),
});
export type MappingProblem = z.infer<typeof MappingProblemSchema>;

/** The answer to checking a mapping. */
export const MappingCheckSchema = z.object({
  valid: z.boolean(),
  format: z.string().optional(),
  errors: z
    .array(MappingProblemSchema)
    .nullish()
    .transform((v) => v ?? []),
});
export type MappingCheck = z.infer<typeof MappingCheckSchema>;

/** The answer to running a mapping on one record: where the record came from, it, its conversion, and our schema's errors. */
export const MappingTestSchema = z.object({
  source: z.enum(['live', 'sample']),
  input: z.unknown(),
  output: z.unknown(),
  errors: z
    .array(z.object({ field: z.string().optional(), message: z.string() }))
    .nullish()
    .transform((v) => v ?? []),
});
export type MappingTest = z.infer<typeof MappingTestSchema>;

/** One field of one of our schema packs. `private` fields are held back from other exchanges. */
export const SchemaFieldSchema = z.object({
  name: z.string(),
  title: z.string().optional(),
  type: z.string().optional(),
  required: z.boolean(),
  private: z.boolean(),
  enum: z.array(z.union([z.string(), z.number(), z.boolean()])).nullish(),
  format: z.string().optional(),
  pattern: z.string().optional(),
  description: z.string().optional(),
});
export type SchemaField = z.infer<typeof SchemaFieldSchema>;

/** One of our schema packs as a field list, grouped into sections when the schema has them. */
export const SchemaViewSchema = z.object({
  pack: z.string(),
  title: z.string(),
  sections: z
    .array(z.object({ title: z.string(), fields: StringList }))
    .nullish()
    .transform((v) => v ?? []),
  fields: z
    .array(SchemaFieldSchema)
    .nullish()
    .transform((v) => v ?? []),
});
export type SchemaView = z.infer<typeof SchemaViewSchema>;
