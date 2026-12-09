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
import { getNetworkConfig } from '../services/network-config.js';
import { getUserStore } from '../services/user-store/index.js';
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
          "Creates the network admin's home org: an active aggregator organisation directly under the network, owned by the network admin, with no approval step. The body is the organisation registration form (`display_name`, `owner.name` and `owner.phone`, the address and the fields of the deployment's org-registration schema, and the organisation `consent`), plus `team_consent` (the coordinator Terms and Privacy) and `serves` (the profile types, network domain ids, of the network admin's own coordinator account). The owner phone becomes the network admin's phone. The same request adds the network admin's coordinator account to the org, as `POST /v1/user/self/add` does; when that step fails the org stays and `coordinator_id` is null, and the console's \"Add myself to my team\" finishes it, whatever `OWNER_SELF_ADD_MODE` is. The profile types and the phone are checked before anything is created: 400 SCHEMA_VALIDATION for a profile type the network does not have, 409 PHONE_EXISTS for another person's phone. Only the network admin; one home org per network, a second setup answers 409 HOME_ORG_EXISTS. A setup that stopped before its approval leaves a pending org, which the next setup removes once it is a minute old.",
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
 *   CONSENT_WRITE_FAILED, IDP_UNAVAILABLE or DB_UNAVAILABLE.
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
  await checkServes(body.serves);
  const form = toOrgForm(body, owner.email);
  const { schemaValues, phoneE164 } = await checkOrgSubmission(form);
  await checkPhoneFree(owner, phoneE164);

  // The org is created on the network admin's current contact. The new phone
  // is checked above and saved after the approval, so every earlier failure
  // leaves the phone as it was; a phone refused at the save removes the new
  // org, which holds nothing yet.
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
  // Gone or decided by another request: that request owns the org now.
  if (approved.kind === 'not_found' || approved.kind === 'already_decided') {
    throw httpError('CONFLICT', {
      fields: { sub_operation: 'approveOrg', outcome: approved.kind },
    });
  }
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
 * Refuses a second setup: there is one home org per network. A home org still
 * `pending` and not written for {@link ABANDONED_SETUP_AGE_MS} (a setup cut
 * off before its approval) is removed, so the network admin can set up again.
 * The delete holds the row until its Keycloak group is gone, so an approval
 * running at the same time either wins (and the setup answers 409) or finds
 * the row gone.
 *
 * @throws {HttpError} HOME_ORG_EXISTS, IDP_UNAVAILABLE or DB_UNAVAILABLE.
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
  if (home.status !== 'pending') throw httpError('HOME_ORG_EXISTS');
  const cutoff = new Date(Date.now() - ABANDONED_SETUP_AGE_MS);
  const removed = await store.deleteIfPending(home.id, cutoff, () =>
    deleteGroupOf(home.id, home.kcGroupId, log),
  );
  if (!removed.ok) {
    throw httpError('DB_UNAVAILABLE', {
      cause: new Error(removed.error.message),
      fields: { sub_operation: 'orgStore.deleteIfPending' },
    });
  }
  if (removed.value === 'not_pending') throw httpError('HOME_ORG_EXISTS');
  if (removed.value === 'aborted') {
    throw httpError('IDP_UNAVAILABLE', { fields: { sub_operation: 'idp.deleteGroup' } });
  }
  log.info({ status: 'success', sub_operation: 'unfinished_home_org_removed', org_id: home.id });
}

/**
 * Deletes an unfinished home org's Keycloak group, if it has one.
 *
 * @returns Whether the group is gone; `false` keeps the org row.
 */
async function deleteGroupOf(
  orgId: string,
  groupId: string | null,
  log: FastifyRequest['log'],
): Promise<boolean> {
  if (!groupId) return true;
  const deleted = await getIdpAdmin().deleteGroup(groupId);
  if (deleted.ok) return true;
  log.warn({
    status: 'failure',
    sub_operation: 'idp.deleteGroup',
    org_id: orgId,
    code: deleted.error.code,
  });
  return false;
}

/**
 * Checks the profile types of the network admin's coordinator account before
 * anything is created.
 *
 * @throws {HttpError} SCHEMA_VALIDATION when one is not a domain of this network.
 */
async function checkServes(serves: readonly string[]): Promise<void> {
  const { domainIds } = await getNetworkConfig();
  if (serves.some((d) => !domainIds.includes(d))) throw selfAddHttpError('NO_PROFILE_TYPES');
}

/**
 * Checks that the network admin can take the new phone before anything is
 * created. The save after the approval checks it again inside its transaction.
 *
 * @param owner - The network admin's email and current phone.
 * @param phoneE164 - The phone from the form.
 * @throws {HttpError} PHONE_EXISTS when another person has the phone,
 *   CONFLICT when the contact is also another account's, or DB_UNAVAILABLE.
 */
async function checkPhoneFree(
  owner: { email: string; phone: string | null },
  phoneE164: string,
): Promise<void> {
  if (phoneE164 === owner.phone) return;
  const users = getUserStore();
  const [byPhone, ownAccount, ownerByPhone] = await Promise.all([
    users.findByContactPhone(phoneE164),
    users.findByContactEmail(owner.email),
    getOrganisationStore().findByOwnerPhone(phoneE164),
  ]);
  if (!byPhone.ok) dbDown('userStore.findByContactPhone', byPhone.error.message);
  if (!ownAccount.ok) dbDown('userStore.findByContactEmail', ownAccount.error.message);
  if (!ownerByPhone.ok) dbDown('orgStore.findByOwnerPhone', ownerByPhone.error.message);
  const otherOwner = ownerByPhone.value && ownerByPhone.value.ownerEmail !== owner.email;
  if (byPhone.value || otherOwner) throw selfAddHttpError('PHONE_EXISTS');
  // A coordinator account on the network admin's contact makes it shared.
  if (ownAccount.value) throw selfAddHttpError('CONTACT_SHARED');
}

/** @throws {HttpError} DB_UNAVAILABLE for a failed store read. */
function dbDown(subOperation: string, message: string): never {
  throw httpError('DB_UNAVAILABLE', {
    cause: new Error(message),
    fields: { sub_operation: subOperation },
  });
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
 * @returns The group id, also when recording it failed so a rollback can
 *   delete it, or `null` when it could not be created.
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
  if (!stamped.ok) logStoreFailure(log, org.id, stamped.error);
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
