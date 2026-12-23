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
});
export type Exchange = z.infer<typeof ExchangeSchema>;
export const ExchangeListSchema = z
  .array(ExchangeSchema)
  .nullish()
  .transform((v) => v ?? []);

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
});
export type ExchangePreview = z.infer<typeof ExchangePreviewSchema>;

/** A handshake request, sent or received. */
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
