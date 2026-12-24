/**
 * Keeps a shared login's `signalstack_org_id` equal to its coordinator
 * account's Signals org (aggregator-dpg#1280).
 *
 * An org owner, or the network admin, acts as their own coordinator account on
 * the same login. A login holds at most one coordinator account, so it has at
 * most one Signals org to act for. With that org on the login, the portal
 * token's `signals_acting_orgs` claim (mapper from #1279) names exactly it, and
 * Signals accepts the forwarded token for that org and refuses any other.
 *
 * Writes are best-effort: a failure is logged and retried on the next acting
 * call. The token carries the new value from its next refresh.
 *
 * @module @aggregator-dpg/api
 */

import { getIdpAdmin } from '../idp-admin/index.js';
import { KC_ATTR } from '../idp-admin/attributes.js';
import { errorMessage } from '@aggregator-dpg/shared-primitives/errors';
import { logger } from '../../logger.js';
import { getIdentityStore } from '../identity-store/index.js';
import { IDP_PROVIDER } from '../idp-admin/provider.js';
import { isSharedLogin } from './shared-login.js';

/** Result of {@link syncLoginOrg}. */
export type LoginOrgSync = 'unchanged' | 'written' | 'failed';

/**
 * The org last written per login, so calls made before the token refreshes do
 * not write again. Bounded: cleared when it grows past this many logins.
 */
const MAX_REMEMBERED_LOGINS = 10_000;
const written = new Map<string, string | null>();

/**
 * Sets (or clears, with `null`) the login's `signalstack_org_id` when the
 * token does not already carry `orgId`.
 *
 * @param subject - Keycloak `sub` of the login.
 * @param orgId - The coordinator account's Signals org, or `null` to clear.
 * @param tokenOrgId - The token's `signalstack_org_id` claim.
 * @returns What happened.
 */
export async function syncLoginOrg(
  subject: string,
  orgId: string | null,
  tokenOrgId: string | undefined,
): Promise<LoginOrgSync> {
  if ((tokenOrgId ?? null) === orgId) return 'unchanged';
  if (written.has(subject) && written.get(subject) === orgId) return 'unchanged';

  return writeLoginOrg(subject, orgId);
}

/** Writes the login's `signalstack_org_id` (`null` clears it). Never throws. */
async function writeLoginOrg(subject: string, orgId: string | null): Promise<LoginOrgSync> {
  let idp: ReturnType<typeof getIdpAdmin>;
  try {
    idp = getIdpAdmin();
  } catch (e) {
    // No Keycloak admin client in this environment: nothing to keep in step.
    logger.warn({ operation: 'syncLoginOrg', status: 'skipped', error: errorMessage(e) });
    return 'failed';
  }
  const res = await idp.setAttributes(subject, { [KC_ATTR.SIGNALSTACK_ORG_ID]: orgId });
  if (!res.ok) {
    logger.warn({
      operation: 'syncLoginOrg',
      status: 'failure',
      code: res.error.code,
      sub: subject,
    });
    return 'failed';
  }
  if (written.size >= MAX_REMEMBERED_LOGINS) written.clear();
  written.set(subject, orgId);
  logger.info({
    operation: 'syncLoginOrg',
    status: 'success',
    sub: subject,
    cleared: orgId === null,
  });
  return 'written';
}

/**
 * Clears the login's Signals org when it no longer holds a coordinator
 * account (unlinked). Used when an acting call names an account that is not
 * linked to the login: if the login still holds a coordinator account, the
 * stamp is that account's and stays.
 *
 * @param subject - Keycloak `sub` of the login.
 * @param tokenOrgId - The token's `signalstack_org_id` claim.
 * @returns What happened.
 */
export async function clearLoginOrgIfUnlinked(
  subject: string,
  tokenOrgId: string | undefined,
): Promise<LoginOrgSync> {
  if (!tokenOrgId) return 'unchanged';
  const accounts = await getIdentityStore().accountsOf(IDP_PROVIDER, subject);
  if (!accounts.ok) return 'failed';
  if (accounts.value.coordinator !== null) return 'unchanged';
  return syncLoginOrg(subject, null, tokenOrgId);
}

/**
 * Clears the Signals org of every shared login holding one of these
 * coordinator accounts, for accounts that were just deactivated, moved or
 * removed. A login that is the coordinator's own (it carries `user_id`) is
 * left alone: its org is that account's. Soft-fail per login: a login left
 * stamped is still refused by the acting check, which clears it then.
 *
 * @param coordinatorIds - The coordinator accounts (`users.id`).
 * @returns How many logins were cleared.
 */
export async function clearLoginOrgOf(coordinatorIds: readonly string[]): Promise<number> {
  let cleared = 0;
  for (const id of coordinatorIds) {
    const subject = await getIdentityStore().subjectOf(id, IDP_PROVIDER);
    if (!subject.ok || !subject.value) continue;
    const accounts = await getIdentityStore().accountsOf(IDP_PROVIDER, subject.value);
    if (!accounts.ok) continue;
    let shared: Awaited<ReturnType<typeof isSharedLogin>>;
    try {
      shared = await isSharedLogin(subject.value, accounts.value);
    } catch (e) {
      logger.warn({ operation: 'clearLoginOrgOf', status: 'skipped', error: errorMessage(e) });
      return cleared;
    }
    if (!shared.ok || !shared.value) continue;
    if ((await writeLoginOrg(subject.value, null)) === 'written') cleared += 1;
  }
  return cleared;
}

/** Test helper: forget what was written. */
export function _resetLoginOrgCache(): void {
  written.clear();
}
