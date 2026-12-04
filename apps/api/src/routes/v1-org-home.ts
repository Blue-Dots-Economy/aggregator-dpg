/**
 * The network admin's home org (`@aggregator-dpg/api`): `POST /v1/org/home/setup`.
 *
 * The network admin (the root's owner) sets up its own team once from the
 * console. One request creates an active aggregator org directly under the
 * root, owned by the network admin, with the fixed slug
 * {@link NETWORK_ADMIN_ORG_SLUG}, and then adds the network admin's own
 * coordinator account to it through the "Add myself to my team" path. After
 * that the org is managed like any other. There is one home org per network;
 * the boot reconcile hands it to a new root owner.
 */

import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { z } from 'zod';
import {
  HomeOrgSetupResponseSchema,
  type HomeOrgSetupResponse,
} from '@aggregator-dpg/shared-primitives/user-org';
import { ProfileTypeSchema } from '@aggregator-dpg/shared-primitives/aggregator';
import { HttpError, httpError } from '../errors/http-error.js';
import { errorResponses } from '../errors/openapi.js';
import { isNetworkAdmin, requireActor, type Actor } from '../services/auth/actor/index.js';
import { approveOrg } from '../services/decisions/org.js';
import { getIdpAdmin } from '../services/idp-admin/index.js';
import { fixedOrgGroupName } from '../services/organisation-root.js';
import {
  getOrganisationStore,
  NETWORK_ADMIN_ORG_SLUG,
  type Organisation,
  type OrgStoreError,
} from '../services/organisation-store/index.js';
import { ownerSelfAdd, saveOwnerPhone } from '../services/registration/owner-self-add.js';
import { stampConsent } from '../services/registration-consent.js';
import {
  checkOrgSubmission,
  createOrgRecord,
  discardHalfCreatedOrg,
  OrgInviteAcceptBodySchema,
  RegistrationConsentBodySchema,
  type OrgForm,
} from './aggregator-orgs.js';
import { guardWriteRate, selfAddHttpError } from './console-shared.js';

/**
 * The setup form: the org registration fields (every other key is a field of
 * the deployment's org-registration schema), the owner's name and phone (the
 * email is the network admin's own), the org consent, and the coordinator
 * consent and profile types of the network admin's coordinator account.
 */
const HomeOrgSetupBodySchema = OrgInviteAcceptBodySchema.omit({
  invite: true,
  owner: true,
  team_consent: true,
})
  .extend({
    owner: z.object({
      name: z.string().min(1).max(200),
      phone: z.string().min(1),
    }),
    team_consent: RegistrationConsentBodySchema,
    serves: z.array(ProfileTypeSchema).min(1).max(50),
  })
  .loose();
type HomeOrgSetupBody = z.infer<typeof HomeOrgSetupBodySchema>;

/**
 * How old a pending home org must be before setup treats it as abandoned and
 * removes it. A setup takes a few seconds, so a younger one is still running
 * (a double submit) and is left alone.
 */
const ABANDONED_SETUP_AGE_MS = 60_000;

/** Keys of the setup form that are not org registration fields. */
const SETUP_ONLY_KEYS = ['serves'] as const;

/**
 * Registers the home org setup route.
 *
 * @param app - Fastify instance to attach the route to.
 */
export function registerV1OrgHomeRoutes(app: FastifyInstance): void {
  app.post(
    '/v1/org/home/setup',
    {
      config: { rbac: { capability: 'network.administer' } },
      schema: {
        tags: ['console'],
        summary: "Set up the network admin's own team org",
        description:
          "Creates the network admin's home org: an active aggregator organisation directly under the network, owned by the network admin, with no approval step. The body is the organisation registration form (`display_name`, `owner.name` and `owner.phone`, the address and the fields of the deployment's org-registration schema, and the organisation `consent`), plus `team_consent` (the coordinator Terms and Privacy) and `serves` (the profile types, network domain ids, of the network admin's own coordinator account). The owner phone becomes the network admin's phone. The same request adds the network admin's coordinator account to the org, as `POST /v1/user/self/add` does; when that step fails the org stays and `coordinator_id` is null, and the console's \"Add myself to my team\" finishes it. Only the network admin; one home org per network, a second setup answers 409 HOME_ORG_EXISTS.",
        body: HomeOrgSetupBodySchema,
        response: {
          201: HomeOrgSetupResponseSchema,
          ...errorResponses(400, 401, 403, 409, 429, 503),
        },
      },
    },
    setupHomeOrg,
  );
}

/**
 * Handles `POST /v1/org/home/setup`.
 *
 * @throws {HttpError} FORBIDDEN, HOME_ORG_EXISTS, SCHEMA_VALIDATION,
 *   INVALID_PHONE, PHONE_EXISTS, CONFLICT, ORG_NAME_TAKEN, a tree limit,
 *   CONSENT_WRITE_FAILED or DB_UNAVAILABLE.
 */
async function setupHomeOrg(req: FastifyRequest, reply: FastifyReply): Promise<FastifyReply> {
  const log = req.log.child({ operation: 'console.org.home_setup' });
  const start = Date.now();
  const { actor, auth } = await requireActor(req);
  if (!isNetworkAdmin(actor)) throw httpError('FORBIDDEN');
  await guardWriteRate(actor, reply);
  // Fastify already validated the body; parsing again gives it its type.
  const body = HomeOrgSetupBodySchema.parse(req.body);

  const store = getOrganisationStore();
  await clearUnfinishedHomeOrg(store, log);
  const owner = await networkAdminContact(store, actor);
  const teamConsent = stampConsent(body.team_consent);
  if (!teamConsent) {
    throw httpError('SCHEMA_VALIDATION', {
      detail: 'team_consent.valid_till must be in the future.',
      fields: { 'team_consent.valid_till': 'invalid' },
    });
  }
  const form = toOrgForm(body, owner.email);
  const { schemaValues, phoneE164 } = await checkOrgSubmission(form);

  // The org is created on the network admin's current contact. The new phone
  // is saved last, so every earlier failure leaves the phone as it was; a
  // refused phone removes the new org, which holds nothing yet.
  const org = await createHomeOrg(store, form, {
    phoneE164: owner.phone,
    ownerEmail: owner.email,
    schemaValues,
    parentId: undefined,
    log,
    slug: NETWORK_ADMIN_ORG_SLUG,
  });
  const groupId = await createGroup(org, log);
  const approved = await approveOrg({ orgId: org.id, decidedBy: actor.userId, log });
  if (approved.kind !== 'approved') {
    await discardHalfCreatedOrg(org.id, groupId, log);
    throw httpError('DB_UNAVAILABLE', {
      fields: { sub_operation: 'approveOrg', outcome: approved.kind, rolled_back: true },
    });
  }
  const phoneSaved = await saveOwnerPhone(actor.userId, phoneE164);
  if (!phoneSaved.success) {
    await discardHalfCreatedOrg(org.id, groupId, log);
    throw selfAddHttpError(phoneSaved.error.code);
  }

  // Always adds the account, even when OWNER_SELF_ADD_MODE is off: setting up
  // the team includes the network admin's own coordinator account.
  const added = await ownerSelfAdd(
    actor,
    auth.subject,
    { org_id: org.id, serves: body.serves, consent: teamConsent },
    log,
    req.id,
  );
  const response: HomeOrgSetupResponse = {
    org_id: org.id,
    coordinator_id: added.success ? added.value.id : null,
  };
  log.info({
    status: 'success',
    latency_ms: Date.now() - start,
    actor_id: actor.userId,
    org_id: org.id,
    kc_group_id: groupId,
    self_added: added.success,
    ...(added.success ? {} : { self_add_error: added.error.code }),
  });
  return reply.status(201).send(response);
}

/**
 * Refuses a second setup: there is one home org per network. A home org that
 * never became active and is older than {@link ABANDONED_SETUP_AGE_MS} (a
 * setup cut off before its approval) is removed, so the network admin can set
 * up again; a younger one belongs to a setup still running.
 *
 * @throws {HttpError} HOME_ORG_EXISTS or DB_UNAVAILABLE.
 */
async function clearUnfinishedHomeOrg(
  store: ReturnType<typeof getOrganisationStore>,
  log: FastifyRequest['log'],
): Promise<void> {
  const existing = await store.findNetworkAdminOrg();
  if (!existing.ok) {
    throw httpError('DB_UNAVAILABLE', {
      cause: new Error(existing.error.message),
      fields: { sub_operation: 'orgStore.findNetworkAdminOrg' },
    });
  }
  const home = existing.value;
  if (!home) return;
  const abandoned = Date.now() - home.createdAt.getTime() > ABANDONED_SETUP_AGE_MS;
  if (home.status === 'active' || !abandoned) throw httpError('HOME_ORG_EXISTS');
  log.warn({ status: 'skipped', org_id: home.id, reason: 'unfinished_home_org_removed' });
  await discardHalfCreatedOrg(home.id, home.kcGroupId, log);
}

/**
 * The network admin's contact: the root owner's email and current phone.
 *
 * @throws {HttpError} FORBIDDEN when the caller does not own the root, or DB_UNAVAILABLE.
 */
async function networkAdminContact(
  store: ReturnType<typeof getOrganisationStore>,
  actor: Actor,
): Promise<{ email: string; phone: string | null }> {
  const root = await store.findRoot();
  if (!root.ok) {
    throw httpError('DB_UNAVAILABLE', {
      cause: new Error(root.error.message),
      fields: { sub_operation: 'orgStore.findRoot' },
    });
  }
  if (root.value?.ownerUserId !== actor.userId) throw httpError('FORBIDDEN');
  return { email: root.value.ownerEmail, phone: root.value.ownerPhone };
}

/** The setup form as an org registration form, owned by the network admin. */
function toOrgForm(body: HomeOrgSetupBody, ownerEmail: string): OrgForm {
  const fields: Record<string, unknown> = { ...body };
  for (const key of SETUP_ONLY_KEYS) delete fields[key];
  return {
    ...fields,
    invite: '',
    display_name: body.display_name,
    consent: body.consent,
    owner: { name: body.owner.name, email: ownerEmail, phone: body.owner.phone },
  };
}

/**
 * Creates the home org. A concurrent setup that took the home slug answers
 * HOME_ORG_EXISTS instead of ORG_SLUG_TAKEN.
 *
 * @throws {HttpError} HOME_ORG_EXISTS, or what {@link createOrgRecord} throws.
 */
async function createHomeOrg(...args: Parameters<typeof createOrgRecord>): Promise<Organisation> {
  try {
    return (await createOrgRecord(...args)).org;
  } catch (e) {
    if (e instanceof HttpError && e.code === 'ORG_SLUG_TAKEN') throw httpError('HOME_ORG_EXISTS');
    throw e;
  }
}

/**
 * Creates the home org's Keycloak group and records it on the org. Soft-fails:
 * the boot mirror creates or adopts the group later.
 *
 * The name is {@link fixedOrgGroupName}, the one the boot mirror adopts.
 *
 * @returns The group id, or `null` when it could not be created.
 */
async function createGroup(org: Organisation, log: FastifyRequest['log']): Promise<string | null> {
  const idp = getIdpAdmin();
  const group = await idp.createGroup(fixedOrgGroupName(org), {
    org_id: org.id,
    display_name: org.displayName,
  });
  if (!group.ok) {
    log.warn({
      status: 'failure',
      sub_operation: 'idp.createGroup',
      org_id: org.id,
      code: group.error.code,
    });
    return null;
  }
  const stamped = await getOrganisationStore().update(org.id, { kcGroupId: group.value.id });
  if (!stamped.ok) {
    logStoreFailure(log, org.id, stamped.error);
    return null;
  }
  return group.value.id;
}

/** Logs a failed write of the group id; the boot mirror records it later. */
function logStoreFailure(log: FastifyRequest['log'], orgId: string, error: OrgStoreError): void {
  log.warn({
    status: 'failure',
    sub_operation: 'orgStore.update.kcGroupId',
    org_id: orgId,
    code: error.code,
  });
}
