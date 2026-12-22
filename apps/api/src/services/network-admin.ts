/**
 * Network-admin logins for network-wide campaigns (#1269).
 *
 * On this release there is no account or organisation table to mark a network
 * admin. So at boot the API makes sure every address in
 * `CAMPAIGN_NETWORK_ADMIN_EMAILS` has a Keycloak user holding the
 * `network_admin` realm role, which is what `requireCampaignCaller` checks.
 * Each admin then signs in to Campaign Manager with OTP like any portal user.
 *
 * Runs only when network campaigns are configured
 * (`CAMPAIGN_NETWORK_AGGREGATOR_ID`). Idempotent; logs outcomes by Keycloak
 * user id, never the address. Keycloak failures are logged, not thrown, and
 * retried on the next boot.
 *
 * @module @aggregator-dpg/api
 */
import { campaignNetworkAggregatorId } from '../config.js';
import { logger } from '../logger.js';
import { KC_ATTR } from './idp-admin/attributes.js';
import type { IdpAdminAdapter } from './idp-admin/interface.js';

/** Realm role that marks a network admin's Keycloak user. */
export const NETWORK_ADMIN_REALM_ROLE = 'network_admin';

/** What {@link ensureNetworkAdminUsers} did for one address. */
export type NetworkAdminSetupOutcome = 'created' | 'reused' | 'skipped' | 'failed';

const OPERATION = 'networkAdmin.ensureUser';

/**
 * Name given to a created admin. The realm's user profile requires first and
 * last name, so a user created without them gets an "update profile" form on
 * first login.
 */
const NETWORK_ADMIN_FIRST_NAME = 'Network';
const NETWORK_ADMIN_LAST_NAME = 'Admin';

/**
 * Makes sure every network admin has a Keycloak user with the network-admin role.
 *
 * @param getIdp - Returns the IdP admin adapter; only called when there is work to do.
 * @param emails - The network admins' addresses (`CAMPAIGN_NETWORK_ADMIN_EMAILS`).
 * @returns One outcome per address, in order; empty when network campaigns
 *   are off or no address is configured.
 * @throws Whatever `getIdp` throws (missing Keycloak admin settings).
 */
export async function ensureNetworkAdminUsers(
  getIdp: () => IdpAdminAdapter,
  emails: readonly string[],
): Promise<NetworkAdminSetupOutcome[]> {
  if (!campaignNetworkAggregatorId()) return [];
  if (emails.length === 0) {
    logger.warn({ operation: OPERATION, status: 'skipped', reason: 'NO_NETWORK_ADMIN_EMAILS' });
    return [];
  }
  const idp = getIdp();
  const outcomes: NetworkAdminSetupOutcome[] = [];
  for (const email of emails) outcomes.push(await ensureNetworkAdminUser(idp, email));
  return outcomes;
}

/**
 * Makes sure one network admin has a Keycloak user with the network-admin role.
 *
 * Creates the user (enabled, email verified, named "Network Admin") when none exists. An existing
 * user is reused as it is, except that a coordinator login (one carrying an
 * `aggregator_id`) is never given the role: a coordinator token is scoped to
 * its own organisation and must not become network-wide.
 *
 * @param idp - The IdP admin adapter.
 * @param email - The admin's address.
 * @returns What happened.
 */
async function ensureNetworkAdminUser(
  idp: IdpAdminAdapter,
  email: string,
): Promise<NetworkAdminSetupOutcome> {
  const found = await idp.findByEmail(email);
  if (!found.ok) {
    logger.error({
      operation: OPERATION,
      status: 'failure',
      sub_operation: 'findByEmail',
      code: found.error.code,
    });
    return 'failed';
  }

  let userId: string;
  let outcome: 'created' | 'reused';
  if (found.value) {
    if (found.value.attributes?.[KC_ATTR.AGGREGATOR_ID]?.length) {
      logger.warn({
        operation: OPERATION,
        status: 'skipped',
        reason: 'ADMIN_IS_COORDINATOR_LOGIN',
        user_id: found.value.id,
      });
      return 'skipped';
    }
    if (!found.value.enabled) {
      logger.warn({
        operation: OPERATION,
        status: 'success',
        reason: 'USER_DISABLED',
        user_id: found.value.id,
      });
    }
    userId = found.value.id;
    outcome = 'reused';
  } else {
    const created = await idp.createUser({
      email,
      username: email,
      firstName: NETWORK_ADMIN_FIRST_NAME,
      lastName: NETWORK_ADMIN_LAST_NAME,
      enabled: true,
    });
    if (!created.ok) {
      logger.error({
        operation: OPERATION,
        status: 'failure',
        sub_operation: 'createUser',
        code: created.error.code,
      });
      return 'failed';
    }
    userId = created.value.id;
    outcome = 'created';
  }

  const role = await idp.assignRealmRole(userId, NETWORK_ADMIN_REALM_ROLE);
  if (!role.ok) {
    logger.error({
      operation: OPERATION,
      status: 'failure',
      sub_operation: 'assignRealmRole',
      code: role.error.code,
      user_id: userId,
      // A missing role is the likely cause and the step most easily missed:
      // realm.json only seeds an empty realm.
      hint: `create the realm role "${NETWORK_ADMIN_REALM_ROLE}" in Keycloak by hand, then restart; see docs/deploy/1269-network-admin-campaigns.md`,
    });
    return 'failed';
  }
  logger.info({ operation: OPERATION, status: 'success', outcome, user_id: userId });
  return outcome;
}
