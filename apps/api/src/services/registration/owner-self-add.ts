/**
 * Owner self-add (`@aggregator-dpg/api`): an org owner creates their own
 * coordinator account in an organisation they own, on the same contact and
 * the same IdP login, approved at once.
 *
 * The owner's Keycloak user is never written here: no `user_id`, no
 * decision stamp, no enable or disable. The approval skips Keycloak for a
 * login that also holds an admin account (`services/decisions/coordinator.ts`).
 */

import type { FastifyBaseLogger } from 'fastify';
import { err, ok, type Result } from '@aggregator-dpg/shared-primitives/result';
import type { SelfAddRequest } from '@aggregator-dpg/shared-primitives/user-org';
import { isNetworkAdmin, type Actor } from '../auth/actor/index.js';
import { approveCoordinator } from '../decisions/coordinator.js';
import { getIdentityStore } from '../identity-store/index.js';
import { IDP_PROVIDER } from '../idp-admin/provider.js';
import { getIdpAdmin, KC_ATTR } from '../idp-admin/index.js';
import { getNetworkConfig } from '../network-config.js';
import { getOrganisationStore, type Organisation } from '../organisation-store/index.js';
import { getUserStore, type Coordinator } from '../user-store/index.js';
import { parseMobilePhone } from '../phone.js';
import { aggregatorConsentWriter, createAggregatorWithSlug } from './coordinator-row.js';

/** Why a self-add was refused. */
export interface SelfAddError {
  code:
    | 'NOT_ORG_OWNER'
    | 'ORG_NOT_ELIGIBLE'
    | 'ALREADY_COORDINATOR'
    | 'NO_PROFILE_TYPES'
    | 'OWNER_PHONE_REQUIRED'
    | 'INVALID_PHONE'
    | 'PHONE_EXISTS'
    | 'CONTACT_SHARED'
    | 'UNAVAILABLE';
  message: string;
}

type SelfAddResult<T> = Result<T, SelfAddError>;

/** Store error codes that mean the owner's contact already has a coordinator row. */
const DUPLICATE_CODES: ReadonlySet<string> = new Set([
  'DUPLICATE',
  'DUPLICATE_EMAIL',
  'DUPLICATE_PHONE',
]);

function refuse(code: SelfAddError['code'], message: string): SelfAddResult<never> {
  return err({ code, message });
}

/**
 * Saves an owner's phone on its contact; every org it owns shows the new phone.
 *
 * @param ownerUserId - The owner's admin account.
 * @param phone - The phone, E.164.
 * @returns Nothing, or why it was not saved: `PHONE_EXISTS` when another
 *   person has it, `CONTACT_SHARED` when the contact is also another account's.
 */
export async function saveOwnerPhone(
  ownerUserId: string,
  phone: string,
): Promise<SelfAddResult<void>> {
  const set = await getOrganisationStore().setOwnerPhone(ownerUserId, phone);
  if (set.ok) return ok(undefined);
  if (set.error.code === 'DUPLICATE_PHONE') return refuse('PHONE_EXISTS', 'phone taken');
  if (set.error.code === 'CONTACT_SHARED') return refuse('CONTACT_SHARED', 'contact shared');
  return refuse('UNAVAILABLE', `organisation store: ${set.error.code}`);
}

/**
 * Adds the calling owner as a coordinator of one of their organisations.
 *
 * The caller must be an admin owning `input.org_id`, an active aggregator org
 * other than Default. The network admin (the root's owner) may self-add only
 * in the network admin org. A coordinator row of the
 * owner's contact that is not active, in the same org and on the same login,
 * is reactivated; any other existing coordinator account is a conflict.
 *
 * @param actor - The resolved caller.
 * @param subject - The caller's IdP subject.
 * @param input - Org, profile types and the server-stamped consent.
 * @param log - Request logger.
 * @param requestId - Forwarded to Signals as `x-request-id`.
 * @returns The approved coordinator, or why it was refused; never throws.
 */
export async function ownerSelfAdd(
  actor: Actor,
  subject: string,
  input: SelfAddRequest,
  log: FastifyBaseLogger,
  requestId?: string,
): Promise<SelfAddResult<Coordinator>> {
  const slog = log.child({
    operation: 'user.self_add',
    actor_id: actor.userId,
    org_id: input.org_id,
  });
  const out = await selfAdd(actor, subject, input, slog, requestId);
  if (out.success) {
    slog.info({ status: 'success', target_id: out.value.id });
  } else {
    const level = out.error.code === 'UNAVAILABLE' ? 'error' : 'info';
    slog[level]({ status: 'failure', error: out.error.code });
  }
  return out;
}

async function selfAdd(
  actor: Actor,
  subject: string,
  input: SelfAddRequest,
  log: FastifyBaseLogger,
  requestId: string | undefined,
): Promise<SelfAddResult<Coordinator>> {
  const owned = await ownedEligibleOrg(actor, input.org_id);
  if (!owned.success) return owned;
  const org = owned.value;
  const newPhone = org.ownerPhone ? null : parsePhoneInput(input.phone);
  if (newPhone && !newPhone.success) return newPhone;

  const networkCfg = await getNetworkConfig();
  const serves = [...new Set(input.serves)];
  if (serves.length === 0 || serves.some((d) => !networkCfg.domainIds.includes(d))) {
    return refuse('NO_PROFILE_TYPES', 'serves lists a domain this network does not have');
  }

  const accounts = await getIdentityStore().accountsOf(IDP_PROVIDER, subject);
  if (!accounts.ok) return refuse('UNAVAILABLE', 'identity store');
  if (accounts.value.admin !== actor.userId) {
    return refuse('NOT_ORG_OWNER', 'login is not the owner account');
  }
  // The checks above write nothing, so a request they refuse leaves the phone as
  // it was. A later failure (Signals, the identity link) keeps the saved phone,
  // which is the owner's own number.
  const withPhone = newPhone ? await withSavedPhone(actor.userId, org.id, newPhone.value) : ok(org);
  if (!withPhone.success) return withPhone;
  const ownerPhone = withPhone.value.ownerPhone;
  if (!ownerPhone) return refuse('UNAVAILABLE', 'owner phone not saved');

  const existing = await getUserStore().findByContactEmail(org.ownerEmail);
  if (!existing.ok) return refuse('UNAVAILABLE', 'user store');
  const target: SelfAddTarget = {
    ownerUserId: actor.userId,
    subject,
    org: withPhone.value,
    serves,
    linkedCoordinator: accounts.value.coordinator,
  };
  const prepared = existing.value
    ? await reactivate(existing.value, target, input.consent, log)
    : await create(target, ownerPhone, input.consent, log);
  if (!prepared.success) return prepared;

  return approve(prepared.value, actor.userId, log, requestId);
}

/**
 * The org the caller adds itself to: it must be an admin that owns the org,
 * and the org must take a self-add.
 *
 * @param actor - The caller.
 * @param orgId - The requested org.
 * @returns The org, or why it cannot be used.
 */
async function ownedEligibleOrg(actor: Actor, orgId: string): Promise<SelfAddResult<Organisation>> {
  if (actor.userType !== 'admin') return refuse('NOT_ORG_OWNER', 'caller is not an org owner');
  const found = await getOrganisationStore().findById(orgId);
  if (!found.ok) return refuse('UNAVAILABLE', 'organisation store');
  const org = found.value;
  if (org?.ownerUserId !== actor.userId) {
    return refuse('NOT_ORG_OWNER', 'caller does not own the organisation');
  }
  const eligible = orgEligibility(actor, org);
  if (eligible !== null) return refuse('ORG_NOT_ELIGIBLE', eligible);
  return ok(org);
}

/**
 * The owner's phone from the request, for an owner with none on record.
 *
 * @param raw - The request's `phone`, if any.
 * @returns The E.164 phone, or why there is none.
 */
function parsePhoneInput(raw: string | undefined): SelfAddResult<string> {
  if (!raw) return refuse('OWNER_PHONE_REQUIRED', 'owner contact has no phone');
  const parsed = parseMobilePhone(raw);
  if (!parsed.ok) return refuse('INVALID_PHONE', 'phone is not a valid mobile number');
  return ok(parsed.value);
}

/**
 * Saves the owner's phone and reads the org again, so it shows the new phone.
 *
 * @param ownerUserId - The owner's admin account.
 * @param orgId - The org the owner adds itself to.
 * @param phone - The E.164 phone.
 * @returns The org with the new phone, or why it was not saved.
 */
async function withSavedPhone(
  ownerUserId: string,
  orgId: string,
  phone: string,
): Promise<SelfAddResult<Organisation>> {
  const saved = await saveOwnerPhone(ownerUserId, phone);
  if (!saved.success) return saved;
  const read = await getOrganisationStore().findById(orgId);
  if (!read.ok || !read.value) return refuse('UNAVAILABLE', 'organisation store read');
  return ok(read.value);
}

/** What a self-add writes, once the caller and the org are checked. */
interface SelfAddTarget {
  /** The owner's admin account id. */
  ownerUserId: string;
  /** The caller's IdP subject. */
  subject: string;
  org: Organisation;
  /** The profile types to serve, each a network domain id. */
  serves: string[];
  /** The coordinator account already linked to the login, or null. */
  linkedCoordinator: string | null;
}

/**
 * Why the org cannot take a self-add, or null when it can.
 */
function orgEligibility(actor: Actor, org: Organisation): string | null {
  if (org.isDefault) return 'the Default org';
  if (isNetworkAdmin(actor) && !org.isNetworkAdminOrg) return 'caller owns the root';
  if (org.status !== 'active') return 'organisation is not active';
  return null;
}

/**
 * Puts a non-active self account of the same org back to `pending` with the
 * new profile types and a new consent row, linking the login first when it
 * has none. Refused when the row belongs to another login or Keycloak user.
 */
async function reactivate(
  row: Coordinator,
  target: SelfAddTarget,
  consent: SelfAddRequest['consent'],
  log: FastifyBaseLogger,
): Promise<SelfAddResult<string>> {
  const checked = await checkReactivation(row, target);
  if (!checked.success) return checked;
  // The login is linked before the row changes, so a failed link leaves the row as it was.
  if (!checked.value.linked) {
    const link = await getIdentityStore().link(row.id, IDP_PROVIDER, target.subject, 'coordinator');
    if (!link.ok) return refuse('UNAVAILABLE', `identity link: ${link.error.code}`);
  }
  // The update takes no hook, so the consent row is written just before it.
  const recorded = await recordReactivationConsent(row.id, consent, log);
  if (!recorded.success) return recorded;
  const updated = await getUserStore().update(row.id, {
    serves: target.serves,
    status: 'pending',
    updatedBy: target.ownerUserId,
  });
  if (!updated.ok) return refuse('UNAVAILABLE', 'user store update');
  return ok(row.id);
}

/**
 * Checks that a coordinator row may be reactivated for this login.
 *
 * @returns Whether the row's login is already linked, or why it is refused.
 */
async function checkReactivation(
  row: Coordinator,
  { subject, org, linkedCoordinator }: SelfAddTarget,
): Promise<SelfAddResult<{ linked: boolean }>> {
  if (row.parentOrgId !== org.id || row.status === 'active') {
    return refuse('ALREADY_COORDINATOR', 'contact already has a coordinator account');
  }
  if (linkedCoordinator !== null && linkedCoordinator !== row.id) {
    return refuse('ALREADY_COORDINATOR', 'login already has a coordinator account');
  }
  const linked = await getIdentityStore().subjectOf(row.id, IDP_PROVIDER);
  if (!linked.ok) return refuse('UNAVAILABLE', 'identity store');
  if (linked.value !== null && linked.value !== subject) {
    return refuse('ALREADY_COORDINATOR', 'coordinator account belongs to another login');
  }
  // A row registered before self-add has its own Keycloak user; one row never gets two logins.
  const legacy = await getIdpAdmin().findByAttribute(KC_ATTR.USER_ID, row.id);
  if (!legacy.ok) return refuse('UNAVAILABLE', 'idp lookup');
  if (legacy.value !== null && legacy.value.id !== subject) {
    return refuse('ALREADY_COORDINATOR', 'coordinator account has its own Keycloak user');
  }
  return ok({ linked: linked.value !== null });
}

/** Writes the consent row of a reactivated account. */
async function recordReactivationConsent(
  rowId: string,
  consent: SelfAddRequest['consent'],
  log: FastifyBaseLogger,
): Promise<SelfAddResult<void>> {
  const recordConsent = await aggregatorConsentWriter({ consent, log });
  if (!recordConsent) return refuse('UNAVAILABLE', 'consent config');
  try {
    await recordConsent(undefined, rowId);
  } catch (e) {
    log.error({
      status: 'failure',
      sub_operation: 'consentLedger.recordAggregatorConsent',
      error_type: e instanceof Error ? e.name : typeof e,
      target_id: rowId,
    });
    return refuse('UNAVAILABLE', 'consent ledger');
  }
  return ok(undefined);
}

/**
 * Creates the coordinator row (with its consent, in one transaction), then
 * links the login; a failed link deletes the row again.
 */
async function create(
  { ownerUserId, subject, org, serves, linkedCoordinator }: SelfAddTarget,
  ownerPhone: string,
  consent: SelfAddRequest['consent'],
  log: FastifyBaseLogger,
): Promise<SelfAddResult<string>> {
  if (linkedCoordinator !== null) {
    return refuse('ALREADY_COORDINATOR', 'login already has a coordinator account');
  }
  const recordConsent = await aggregatorConsentWriter({ consent, log });
  if (!recordConsent) return refuse('UNAVAILABLE', 'consent config');

  const users = getUserStore();
  // The account carries the organisation's name, which is also its Signals org name and link slug.
  const created = await createAggregatorWithSlug(users, org.displayName, {
    domains: serves,
    contact: { name: org.ownerName ?? org.displayName, email: org.ownerEmail, phone: ownerPhone },
    consent,
    recordConsent,
    orgId: org.id,
    legacyOrgDetails: null,
    locations: [],
    inviteId: null,
    profile: {},
    profileRef: null,
    createdBy: ownerUserId,
  });
  if (!created.ok) {
    if (DUPLICATE_CODES.has(created.error.code)) {
      return refuse('ALREADY_COORDINATOR', 'contact already has a coordinator account');
    }
    return refuse('UNAVAILABLE', `user store create: ${created.error.code}`);
  }
  const id = created.value.id;

  const link = await getIdentityStore().link(id, IDP_PROVIDER, subject, 'coordinator');
  if (!link.ok) {
    const removed = await users.deleteById(id);
    log.error({
      status: 'failure',
      sub_operation: 'identityStore.link',
      code: link.error.code,
      target_id: id,
      rolled_back: removed.ok,
    });
    return refuse('UNAVAILABLE', 'identity link');
  }
  return ok(id);
}

/** Inputs of {@link createOwnerTeamAccount}. */
export interface OwnerTeamAccountInput {
  /** The organisation, as just registered; its owner contact must have a phone. */
  org: Organisation;
  /** The owner's IdP subject. */
  subject: string;
  /** The profile types to serve, each a network domain id. */
  serves: string[];
  /** The server-stamped coordinator consent the owner gave at registration. */
  consent: SelfAddRequest['consent'];
}

/**
 * Creates the owner's coordinator account in an organisation that is still
 * pending, linked to the owner's login, with its consent row in the same
 * transaction. The account stays `pending` until the organisation is
 * activated ({@link approveOwnerTeamAccount}).
 *
 * @param input - The organisation, the owner's login, the profile types and the consent.
 * @param log - Request logger.
 * @returns The new coordinator id, or why it was not created; never throws.
 */
export async function createOwnerTeamAccount(
  input: OwnerTeamAccountInput,
  log: FastifyBaseLogger,
): Promise<SelfAddResult<string>> {
  const { org } = input;
  const slog = log.child({ operation: 'user.owner_team_account.create', org_id: org.id });
  const out = await createTeamAccount(input, slog);
  if (out.success) slog.info({ status: 'success', target_id: out.value });
  else slog.warn({ status: 'failure', error: out.error.code });
  return out;
}

async function createTeamAccount(
  { org, subject, serves, consent }: OwnerTeamAccountInput,
  log: FastifyBaseLogger,
): Promise<SelfAddResult<string>> {
  if (!org.ownerPhone) return refuse('OWNER_PHONE_REQUIRED', 'owner contact has no phone');
  const networkCfg = await getNetworkConfig();
  const unique = [...new Set(serves)];
  if (unique.length === 0 || unique.some((d) => !networkCfg.domainIds.includes(d))) {
    return refuse('NO_PROFILE_TYPES', 'serves lists a domain this network does not have');
  }
  return create(
    { ownerUserId: org.ownerUserId, subject, org, serves: unique, linkedCoordinator: null },
    org.ownerPhone,
    consent,
    log,
  );
}

/**
 * Approves the owner's pending coordinator account in an organisation that
 * has just been activated. Does nothing when the owner has no pending
 * account in that organisation.
 *
 * @param org - The activated organisation.
 * @param log - Request logger.
 * @param requestId - Forwarded to Signals as `x-request-id`.
 * @returns The approved account id, `null` when there was nothing to approve, or why it failed; never throws.
 */
export async function approveOwnerTeamAccount(
  org: Organisation,
  log: FastifyBaseLogger,
  requestId?: string,
): Promise<SelfAddResult<string | null>> {
  const slog = log.child({ operation: 'user.owner_team_account.approve', org_id: org.id });
  const found = await getUserStore().findByContactEmail(org.ownerEmail);
  if (!found.ok) {
    slog.error({ status: 'failure', error: 'UNAVAILABLE', sub_operation: 'userStore' });
    return refuse('UNAVAILABLE', 'user store');
  }
  const row = found.value;
  if (row?.status !== 'pending' || row.parentOrgId !== org.id) {
    slog.debug({ status: 'skipped' });
    return ok(null);
  }
  const approved = await approve(row.id, org.ownerUserId, slog, requestId);
  if (!approved.success) {
    slog.warn({ status: 'failure', error: approved.error.code, target_id: row.id });
    return approved;
  }
  slog.info({ status: 'success', target_id: row.id });
  return ok(row.id);
}

/** Runs the approval for the prepared row and returns it. */
async function approve(
  id: string,
  decidedBy: string,
  log: FastifyBaseLogger,
  requestId: string | undefined,
): Promise<SelfAddResult<Coordinator>> {
  const outcome = await approveCoordinator({
    userId: id,
    decidedBy,
    log,
    ...(requestId ? { requestId } : {}),
  });
  switch (outcome.kind) {
    case 'approved':
      break;
    case 'already_decided':
      if (outcome.status !== 'active') {
        return refuse('ALREADY_COORDINATOR', 'coordinator account was decided meanwhile');
      }
      break;
    case 'org_inactive':
      return refuse('ORG_NOT_ELIGIBLE', 'organisation is not active');
    case 'no_profile_types':
      return refuse('NO_PROFILE_TYPES', 'serves no network domain');
    case 'not_found':
    case 'unavailable':
      return refuse('UNAVAILABLE', `approval: ${outcome.kind}`);
  }
  const row = await getUserStore().findById(id);
  if (!row.ok || !row.value) return refuse('UNAVAILABLE', 'user store read');
  return ok(row.value);
}
