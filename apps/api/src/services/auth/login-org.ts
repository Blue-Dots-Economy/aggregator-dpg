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

/** Test helper: forget what was written. */
export function _resetLoginOrgCache(): void {
  written.clear();
}
