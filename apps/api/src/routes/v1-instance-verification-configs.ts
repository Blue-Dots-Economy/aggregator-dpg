/**
 * Verification config routes of the api app, for the network admin.
 *
 *   GET   /v1/instance/verification/configs/list                 configs, newest first
 *   POST  /v1/instance/verification/configs/create               a new config
 *   GET   /v1/instance/verification/configs/read/:config_id      one config
 *   PATCH /v1/instance/verification/configs/update/:config_id    change an active config
 *   POST  /v1/instance/verification/configs/retire/:config_id    retire a config
 *
 * A verification config names the attributes of one profile type and schema
 * version that a feature such as credentials uses. The console's settings
 * pages manage them here. Each write is checked against the profile type
 * schemas of the loaded network config. Logs carry ids and the scope only,
 * never names, attribute lists or settings.
 *
 * @module apps/api/routes/v1-instance-verification-configs
 */

import { createHash } from 'node:crypto';
import type { FastifyBaseLogger, FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { schemaAttributes } from '@aggregator-dpg/network-config/attributes';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';
import {
  ConfigAttributeSchema,
  CreateVerificationConfigInputSchema,
  UpdateVerificationConfigInputSchema,
  mergeSettings,
  pointerSegment,
  VERIFICATION_CONFIG_STATUSES,
  VERIFICATION_CONFIG_TYPES,
  checkVerificationConfig,
  unknownAttributeKeys,
  type VerificationConfigContext,
  type VerificationConfigErrorCode,
  type VerificationConfigFieldError,
} from '@aggregator-dpg/network-config/verification-config';
import { verificationConfigHash } from '@aggregator-dpg/network-config/verification-config-hash';
import { config, providerKeysFor } from '../config.js';
import { httpError, type HttpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { isNetworkAdmin, requireActor } from '../services/auth/actor/index.js';
import { getIdempotencyStore } from '../services/idempotency-store/index.js';
import type { IdempotencyEntryKey } from '../services/idempotency-store/interface.js';
import { getNetworkConfig } from '../services/network-config.js';
import {
  DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE,
  MAX_VERIFICATION_CONFIG_PAGE_SIZE,
  getVerificationConfigStore,
  type UpdateVerificationConfigPatch,
  type VerificationConfig,
  type VerificationConfigStoreError,
} from '../services/verification-config/index.js';

/** Path of the routes, without the operation segment. */
const BASE_PATH = '/v1/instance/verification/configs';

/** Content type of a JSON Merge Patch body (RFC 7396). */
const MERGE_PATCH_CONTENT_TYPE = 'application/merge-patch+json';

/** Namespace of the create route's retry keys. */
const CREATE_IDEMPOTENCY_NAMESPACE = 'verification-config-create';

/** A strong entity tag: a quoted opaque string (RFC 9110 section 8.8.3). */
const STRONG_ETAG = /^"([^"]*)"$/;

/** A version number as the `ETag` carries it. Versions start at 1. */
const VERSION_TEXT = /^[1-9][0-9]*$/;

/** Stands for an `If-Match` tag that is not a version number. No stored config has this version. */
const NO_SUCH_VERSION = 0;

/** A verification config as the API returns it. */
export const VerificationConfigRecordSchema = z.object({
  config_id: z.guid(),
  config_type: z.enum(VERIFICATION_CONFIG_TYPES),
  profile_type: z.string(),
  schema_version: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  attributes: z.array(ConfigAttributeSchema),
  attributes_hash: z.string(),
  settings: z.record(z.string(), z.unknown()),
  status: z.enum(VERIFICATION_CONFIG_STATUSES),
  unknown_keys: z
    .array(z.string())
    .describe(
      'Attribute keys of this config that the profile type schema loaded by the API does not have. Every key when the profile type or schema version is not in the loaded configuration.',
    ),
  version: z.number().int(),
  created_at: z.iso.datetime(),
  updated_at: z.iso.datetime(),
  updated_by: z.string().describe('User id of the admin who made the last change.'),
  retired_at: z.iso.datetime().nullable(),
});
export type VerificationConfigRecord = z.infer<typeof VerificationConfigRecordSchema>;

/** Response of the list route. */
export const VerificationConfigListResponseSchema = z.object({
  data: z.array(VerificationConfigRecordSchema),
  next_cursor: z.string().nullable(),
});

const ListQuerySchema = z.object({
  config_type: z.enum(VERIFICATION_CONFIG_TYPES).optional(),
  profile_type: z.string().min(1).optional(),
  schema_version: z.string().min(1).optional(),
  status: z
    .enum([...VERIFICATION_CONFIG_STATUSES, 'all'])
    .default('active')
    .describe('`all` returns active and retired configs.'),
  limit: z.coerce
    .number()
    .int()
    .min(1)
    .max(MAX_VERIFICATION_CONFIG_PAGE_SIZE)
    .default(DEFAULT_VERIFICATION_CONFIG_PAGE_SIZE),
  cursor: z.string().min(1).optional().describe('`next_cursor` of the previous page.'),
});

const ConfigParamsSchema = z.object({ config_id: z.guid() });

const CreateHeadersSchema = z.looseObject({
  'idempotency-key': z
    .string()
    .min(1)
    .max(255)
    .optional()
    .describe('One per create; send the same key on a retry to get the first answer back.'),
});

const WriteHeadersSchema = z.looseObject({
  'if-match': z
    .string()
    .optional()
    .describe('The ETag from the read of this config; the config must still be at that version.'),
});

/** What the user sees for each rule a config can break. */
const FIELD_ERROR_DETAILS: Record<VerificationConfigErrorCode, string> = {
  unknown_profile_type: 'This is not a profile type of this instance.',
  unknown_schema_version: 'This is not a schema version of the profile type.',
  unknown_attribute: 'The schema does not have this attribute.',
  duplicate_attribute: 'This attribute is listed more than once.',
  no_required_attribute: 'Mark at least one attribute as required.',
  invalid_settings: 'This setting is not valid for the config type.',
  unknown_credential_provider: 'This credential provider is not set up for this instance.',
};

/** Attribute keys by profile type id, then by schema version, of one loaded network config. */
type ProfileTypeKeys = VerificationConfigContext['profileTypes'];

/**
 * The attribute keys of each loaded network config.
 *
 * The network config is loaded once per process, so the keys are listed once
 * and reused. A replaced config gets its own entry.
 */
const profileTypeKeysByConfig = new WeakMap<ResolvedNetworkConfig, ProfileTypeKeys>();

/** Lists the attribute keys of a JSON Schema, as `GET /v1/instance/profile-types` lists them. */
function schemaKeys(schema: Record<string, unknown>): string[] {
  return schemaAttributes(schema).sections.flatMap((section) =>
    section.attributes.map((attribute) => attribute.key),
  );
}

/** Lists the attribute keys of every item schema of every profile type. */
function buildProfileTypeKeys(cfg: ResolvedNetworkConfig): ProfileTypeKeys {
  const byProfileType: Record<string, Record<string, string[]>> = {};
  for (const id of cfg.domainIds) {
    const domain = cfg.domains[id];
    if (!domain) continue;
    const versions: Record<string, string[]> = {};
    const others = cfg.network.domains.find((entry) => entry.id === id)?.item_schemas ?? {};
    for (const [itemType, schema] of Object.entries(others)) {
      versions[itemType] = schemaKeys(schema);
    }
    // The resolved default schema is the one `GET /v1/instance/profile-types` lists.
    versions[domain.itemType] = schemaKeys(domain.schema);
    byProfileType[domain.id] = versions;
  }
  return byProfileType;
}

/** Returns what a config is checked against: the loaded schemas and the allowed providers. */
async function checkContext(): Promise<VerificationConfigContext> {
  const cfg = await getNetworkConfig();
  let profileTypes = profileTypeKeysByConfig.get(cfg);
  if (!profileTypes) {
    profileTypes = buildProfileTypeKeys(cfg);
    profileTypeKeysByConfig.set(cfg, profileTypes);
  }
  return { profileTypes, credentialProviders: providerKeysFor(config.CREDENTIAL_PROVIDERS, 'vc') };
}

/** The attribute keys of one scope; none when the profile type or schema version is not loaded. */
function keysOfScope(
  profileTypes: ProfileTypeKeys,
  profileType: string,
  schemaVersion: string,
): readonly string[] {
  const versions = Object.hasOwn(profileTypes, profileType) ? profileTypes[profileType] : undefined;
  if (!versions || !Object.hasOwn(versions, schemaVersion)) return [];
  return versions[schemaVersion] ?? [];
}

/**
 * Builds the wire record of a stored config.
 *
 * @param stored - The config from the store.
 * @param profileTypes - The loaded attribute keys, for `unknown_keys`.
 */
function toRecord(
  stored: VerificationConfig,
  profileTypes: ProfileTypeKeys,
): VerificationConfigRecord {
  return {
    config_id: stored.id,
    config_type: stored.configType,
    profile_type: stored.profileType,
    schema_version: stored.schemaVersion,
    name: stored.name,
    description: stored.description,
    attributes: stored.attributes,
    attributes_hash: stored.attributesHash,
    settings: stored.settings,
    status: stored.status,
    unknown_keys: unknownAttributeKeys(
      stored.attributes,
      keysOfScope(profileTypes, stored.profileType, stored.schemaVersion),
    ),
    version: stored.version,
    created_at: stored.createdAt.toISOString(),
    updated_at: stored.updatedAt.toISOString(),
    updated_by: stored.updatedBy,
    retired_at: stored.retiredAt ? stored.retiredAt.toISOString() : null,
  };
}

/** The `ETag` of a config: its version number in quotes. */
function etagOf(record: VerificationConfigRecord): string {
  return `"${record.version}"`;
}

/** The 412 answer for an `If-Match` that is not the stored version. */
function configChanged(): HttpError {
  return httpError('PRECONDITION_FAILED', {
    detail: 'This config changed after you opened it. Reload it and try again.',
  });
}

/**
 * Throws the HTTP error of a failed store call.
 *
 * @param error - The store's error.
 * @param subOperation - The store method, for the log.
 * @throws {HttpError} Always.
 */
function throwStoreError(error: VerificationConfigStoreError, subOperation: string): never {
  switch (error.code) {
    case 'VERIFICATION_CONFIG_NOT_FOUND':
      throw httpError('VERIFICATION_CONFIG_NOT_FOUND');
    case 'VERIFICATION_CONFIG_EXISTS':
      throw httpError('VERIFICATION_CONFIG_EXISTS');
    case 'VERIFICATION_CONFIG_DUPLICATE':
      throw httpError('VERIFICATION_CONFIG_DUPLICATE');
    case 'VERIFICATION_CONFIG_RETIRED':
      throw httpError('VERIFICATION_CONFIG_RETIRED');
    case 'VERSION_MISMATCH':
      throw configChanged();
    case 'INVALID_CURSOR':
      throw httpError('SCHEMA_VALIDATION', {
        detail: 'cursor is invalid',
        fields: { field: 'cursor' },
      });
    case 'INVALID_PATCH':
      // The update route always sends attributes and their hash together.
      throw httpError('INTERNAL', {
        cause: new Error(error.message),
        fields: { sub_operation: subOperation },
      });
    case 'DB_UNAVAILABLE':
      throw httpError('DB_UNAVAILABLE', {
        cause: new Error(error.message),
        fields: { sub_operation: subOperation },
      });
  }
}

/** The JSON Pointer of the `settings` field in a request body. */
const SETTINGS_POINTER = '/settings';

/** Tells whether a field error points at `settings` or a field inside it. */
function isSettingsPointer(pointer: string): boolean {
  return pointer === SETTINGS_POINTER || pointer.startsWith(`${SETTINGS_POINTER}/`);
}

/**
 * Tells whether a field error is about a part of `settings` that the patch does not send.
 *
 * Such a part keeps its stored value, so its errors do not refuse the update.
 *
 * @param pointer - The JSON Pointer of the field error.
 * @param sent - The `settings` of the update request; undefined when it has none.
 */
function isUnsentSettingsPointer(
  pointer: string,
  sent: Readonly<Record<string, unknown>> | undefined,
): boolean {
  if (!isSettingsPointer(pointer)) return false;
  if (sent === undefined) return true;
  if (pointer === SETTINGS_POINTER) return false;
  return !Object.keys(sent).some((key) => {
    const keyPointer = `${SETTINGS_POINTER}/${pointerSegment(key)}`;
    return pointer === keyPointer || pointer.startsWith(`${keyPointer}/`);
  });
}

/**
 * Refuses a config that breaks a content rule, with one field error per broken rule.
 *
 * @param errors - The outcome of `checkVerificationConfig`.
 * @throws {HttpError} SCHEMA_VALIDATION when `errors` is not empty.
 */
function refuseFieldErrors(errors: readonly VerificationConfigFieldError[]): void {
  if (errors.length === 0) return;
  throw httpError('SCHEMA_VALIDATION', {
    // The central handler turns `issues` into the `errors` list of the problem body.
    fields: {
      issues: errors.map((error) => ({
        instancePath: error.pointer,
        keyword: error.code,
        message: FIELD_ERROR_DETAILS[error.code],
      })),
    },
  });
}

/**
 * Reads the version the caller last read from `If-Match`.
 *
 * @returns The version; a version no config has when the tag is not a version number.
 * @throws {HttpError} PRECONDITION_REQUIRED when the header is missing, a wildcard or a weak tag.
 */
function expectedVersion(ifMatch: string | undefined): number {
  const tag = ifMatch === undefined ? undefined : STRONG_ETAG.exec(ifMatch.trim())?.[1];
  if (tag === undefined) {
    throw httpError('PRECONDITION_REQUIRED', {
      detail: 'Send the ETag of the config in an If-Match header.',
    });
  }
  return VERSION_TEXT.test(tag) ? Number(tag) : NO_SUCH_VERSION;
}

/** Hashes a create body, so a retry key that comes with another body is told apart. */
function bodyHashOf(body: unknown): string {
  return createHash('sha256').update(JSON.stringify(body), 'utf8').digest('base64url');
}

/**
 * Claims a retry key, or returns the first answer when the key already finished.
 *
 * A store failure is logged and the create goes ahead without the key. The
 * config store still refuses a second active config for the scope.
 *
 * @throws {HttpError} IDEMPOTENCY_KEY_REUSED (422) or REQUEST_IN_PROGRESS (409).
 */
async function beginRetryKey(
  entry: IdempotencyEntryKey,
  log: FastifyBaseLogger,
): Promise<
  { kind: 'started'; token: string } | { kind: 'replay'; record: VerificationConfigRecord } | null
> {
  const begun = await getIdempotencyStore().begin(entry);
  if (!begun.success) {
    log.warn({ status: 'failure', sub_operation: 'idempotency.begin', error: begun.error.code });
    return null;
  }
  switch (begun.value.kind) {
    case 'started':
      return { kind: 'started', token: begun.value.token };
    case 'reused':
      log.warn({ status: 'skipped', reason: 'idempotency_key_reused' });
      throw httpError('IDEMPOTENCY_KEY_REUSED');
    case 'running':
      log.warn({ status: 'skipped', reason: 'request_in_progress' });
      throw httpError('REQUEST_IN_PROGRESS');
    case 'replay': {
      const replay = VerificationConfigRecordSchema.safeParse(begun.value.response);
      if (replay.success) {
        log.info({ status: 'skipped', reason: 'idempotent_replay' });
        return { kind: 'replay', record: replay.data };
      }
      log.warn({
        status: 'failure',
        sub_operation: 'idempotency.replay',
        error: 'unreadable_response',
      });
      return null;
    }
  }
}

/** Stores the answer of a finished create for retries; a failure is logged. */
async function completeRetryKey(
  entry: IdempotencyEntryKey,
  record: VerificationConfigRecord,
  log: FastifyBaseLogger,
): Promise<void> {
  const done = await getIdempotencyStore().complete(entry, record);
  if (!done.success) {
    log.warn({ status: 'failure', sub_operation: 'idempotency.complete', error: done.error.code });
  }
}

/** Frees the retry key of a failed create, so the retry runs again. */
async function releaseRetryKey(
  entry: IdempotencyEntryKey,
  token: string,
  log: FastifyBaseLogger,
): Promise<void> {
  const released = await getIdempotencyStore().release(entry, token);
  if (!released.success) {
    log.warn({
      status: 'failure',
      sub_operation: 'idempotency.release',
      error: released.error.code,
    });
  }
}

/** The log fields of a write: the config's id and scope, and who made the change. */
function writeLogFields(record: VerificationConfigRecord, actorId: string) {
  return {
    status: 'success',
    config_id: record.config_id,
    config_type: record.config_type,
    profile_type: record.profile_type,
    schema_version: record.schema_version,
    actor_id: actorId,
  };
}

/**
 * Registers the `/v1/instance/verification/configs/*` console routes.
 *
 * @param base - Fastify instance to attach the routes to.
 */
export function registerV1InstanceVerificationConfigRoutes(base: FastifyInstance): void {
  const app = base.withTypeProvider<ZodTypeProvider>();

  app.get(
    `${BASE_PATH}/list`,
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'listVerificationConfigs',
        security: [{ bearerAuth: [] }],
        summary: 'List verification configs (network admin)',
        description:
          'Verification configs of this instance, newest first. Active configs only unless `status` asks for `retired` or `all`. Cursor paged: pass `next_cursor` back as `cursor`; it is null on the last page.',
        querystring: ListQuerySchema,
        response: {
          200: VerificationConfigListResponseSchema,
          ...errorResponses(400, 401, 403, 503),
        },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      const query = req.query;
      const page = await getVerificationConfigStore().list({
        configType: query.config_type,
        profileType: query.profile_type,
        schemaVersion: query.schema_version,
        status: query.status,
        limit: query.limit,
        cursor: query.cursor,
      });
      if (!page.ok) throwStoreError(page.error, 'verificationConfigStore.list');
      const { profileTypes } = await checkContext();
      return reply.status(200).send({
        data: page.value.items.map((item) => toRecord(item, profileTypes)),
        next_cursor: page.value.nextCursor,
      });
    },
  );

  app.post(
    `${BASE_PATH}/create`,
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'createVerificationConfig',
        security: [{ bearerAuth: [] }],
        summary: 'Create a verification config (network admin)',
        description:
          'Creates an active config for one config type, profile type and schema version. The attributes must be keys of that schema, each listed once, with at least one required. A broken rule answers 400 with one entry per field in `errors` (codes unknown_profile_type, unknown_schema_version, unknown_attribute, duplicate_attribute, no_required_attribute, invalid_settings, unknown_credential_provider). 409 verification_config_exists when the scope already has an active config of this type; 409 verification_config_duplicate when an active config of this type has the same content. Answers 201 with the record, a Location header (the read path) and an ETag. A retry with the same Idempotency-Key and body gets the first answer; another body answers 422, and a retry while the first is running answers 409.',
        headers: CreateHeadersSchema,
        body: CreateVerificationConfigInputSchema,
        response: {
          201: VerificationConfigRecordSchema,
          ...errorResponses(400, 401, 403, 409, 422, 503),
        },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      const body = req.body;
      const log = req.log.child({ operation: 'console.verificationConfig.create' });

      const retryKey = req.headers['idempotency-key'];
      const entry: IdempotencyEntryKey | null = retryKey
        ? {
            namespace: CREATE_IDEMPOTENCY_NAMESPACE,
            scope: actor.userId,
            key: retryKey,
            bodyHash: bodyHashOf(body),
          }
        : null;
      const claim = entry ? await beginRetryKey(entry, log) : null;
      const answer = (record: VerificationConfigRecord) =>
        reply
          .status(201)
          .header('location', `${BASE_PATH}/read/${record.config_id}`)
          .header('etag', etagOf(record))
          .send(record);
      if (claim?.kind === 'replay') return answer(claim.record);

      try {
        const context = await checkContext();
        refuseFieldErrors(checkVerificationConfig(body, context));
        const created = await getVerificationConfigStore().create(
          {
            configType: body.config_type,
            profileType: body.profile_type,
            schemaVersion: body.schema_version,
            name: body.name,
            description: body.description ?? null,
            attributes: body.attributes,
            attributesHash: verificationConfigHash(body),
            settings: body.settings,
          },
          actor.userId,
        );
        if (!created.ok) throwStoreError(created.error, 'verificationConfigStore.create');
        const record = toRecord(created.value, context.profileTypes);
        req.log.info({
          operation: 'console.verificationConfig.create',
          ...writeLogFields(record, actor.userId),
        });
        if (entry) await completeRetryKey(entry, record, log);
        return await answer(record);
      } catch (e) {
        if (entry && claim?.kind === 'started') await releaseRetryKey(entry, claim.token, log);
        throw e;
      }
    },
  );

  app.get(
    `${BASE_PATH}/read/:config_id`,
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'readVerificationConfig',
        security: [{ bearerAuth: [] }],
        summary: 'Read one verification config (network admin)',
        description:
          'One config, active or retired. The ETag header is the config version in quotes; send it back as If-Match with an update or a retire. `unknown_keys` lists the attributes the loaded profile type schema no longer has.',
        params: ConfigParamsSchema,
        response: {
          200: VerificationConfigRecordSchema,
          ...errorResponses(400, 401, 403, 404, 503),
        },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      const stored = await getVerificationConfigStore().read(req.params.config_id);
      if (!stored.ok) throwStoreError(stored.error, 'verificationConfigStore.read');
      if (!stored.value) throw httpError('VERIFICATION_CONFIG_NOT_FOUND');
      const { profileTypes } = await checkContext();
      const record = toRecord(stored.value, profileTypes);
      return reply.status(200).header('etag', etagOf(record)).send(record);
    },
  );

  app.post(
    `${BASE_PATH}/retire/:config_id`,
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        operationId: 'retireVerificationConfig',
        security: [{ bearerAuth: [] }],
        summary: 'Retire a verification config (network admin)',
        description:
          'Sets the config to retired. It stays readable and its scope is free for a new config. Takes no body. Needs If-Match with the ETag from the read: 428 without one, 412 when the config changed since. Retiring a retired config answers 200 with the record as stored. A retired config cannot be made active again.',
        params: ConfigParamsSchema,
        headers: WriteHeadersSchema,
        response: {
          200: VerificationConfigRecordSchema,
          ...errorResponses(400, 401, 403, 404, 412, 428, 503),
        },
      },
    },
    async (req, reply) => {
      const { actor } = await requireActor(req);
      if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
      const version = expectedVersion(req.headers['if-match']);
      const retired = await getVerificationConfigStore().retire(
        req.params.config_id,
        version,
        actor.userId,
      );
      if (!retired.ok) throwStoreError(retired.error, 'verificationConfigStore.retire');
      const { profileTypes } = await checkContext();
      const record = toRecord(retired.value, profileTypes);
      req.log.info({
        operation: 'console.verificationConfig.retire',
        ...writeLogFields(record, actor.userId),
      });
      return reply.status(200).header('etag', etagOf(record)).send(record);
    },
  );

  // The update route has its own scope, so only it accepts a merge patch body.
  void base.register(async (scope) => {
    scope.addContentTypeParser(
      MERGE_PATCH_CONTENT_TYPE,
      { parseAs: 'string' },
      scope.getDefaultJsonParser('error', 'error'),
    );
    scope.withTypeProvider<ZodTypeProvider>().patch(
      `${BASE_PATH}/update/:config_id`,
      {
        config: { rbac: { capability: 'network.administer' } },
        schema: {
          tags: ['console'],
          operationId: 'updateVerificationConfig',
          security: [{ bearerAuth: [] }],
          summary: 'Update a verification config (network admin)',
          description:
            'Changes the name, description, attributes or settings of an active config. An absent field is not changed; `description: null` clears it; `attributes` replaces the stored list. `settings` is merged key by key: an absent key is not changed, a `null` key is removed, any other value replaces the stored one. The config type, profile type and schema version cannot change. The stored config with the patch applied is checked with the rules of the create route, so a config whose schema lost an attribute must drop it in the same patch. Only the settings keys the patch sends are checked; every other stored key, the credential provider included, is kept unchecked. Needs If-Match with the ETag from the read: 428 without one, 412 when the config changed since. A patch that changes nothing answers 200 with the same version. 409 verification_config_retired for a retired config; 409 verification_config_duplicate when another active config has the same content.',
          consumes: [MERGE_PATCH_CONTENT_TYPE, 'application/json'],
          params: ConfigParamsSchema,
          headers: WriteHeadersSchema,
          body: UpdateVerificationConfigInputSchema,
          response: {
            200: VerificationConfigRecordSchema,
            ...errorResponses(400, 401, 403, 404, 409, 412, 428, 503),
          },
        },
      },
      async (req, reply) => {
        const { actor } = await requireActor(req);
        if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
        const id = req.params.config_id;
        const body = req.body;
        const version = expectedVersion(req.headers['if-match']);
        const store = getVerificationConfigStore();

        const stored = await store.read(id);
        if (!stored.ok) throwStoreError(stored.error, 'verificationConfigStore.read');
        const current = stored.value;
        if (!current) throw httpError('VERIFICATION_CONFIG_NOT_FOUND');
        if (current.version !== version) throw configChanged();
        if (current.status === 'retired') throw httpError('VERIFICATION_CONFIG_RETIRED');

        const context = await checkContext();
        const scopeOf = {
          config_type: current.configType,
          profile_type: current.profileType,
          schema_version: current.schemaVersion,
        };
        const settings =
          body.settings === undefined ? undefined : mergeSettings(current.settings, body.settings);
        const fieldErrors = checkVerificationConfig(
          {
            ...scopeOf,
            attributes: body.attributes ?? current.attributes,
            settings: settings ?? current.settings,
          },
          context,
        );
        refuseFieldErrors(
          fieldErrors.filter((error) => !isUnsentSettingsPointer(error.pointer, body.settings)),
        );

        const patch: UpdateVerificationConfigPatch = {
          name: body.name,
          description: body.description,
          settings,
        };
        if (body.attributes !== undefined) {
          patch.attributes = body.attributes;
          patch.attributesHash = verificationConfigHash({
            ...scopeOf,
            attributes: body.attributes,
          });
        }
        // The store checks the version again in the same step as the write.
        const updated = await store.update(id, patch, version, actor.userId);
        if (!updated.ok) throwStoreError(updated.error, 'verificationConfigStore.update');
        const record = toRecord(updated.value, context.profileTypes);
        req.log.info({
          operation: 'console.verificationConfig.update',
          ...writeLogFields(record, actor.userId),
          fields: Object.keys(body),
        });
        return reply.status(200).header('etag', etagOf(record)).send(record);
      },
    );
  });
}
