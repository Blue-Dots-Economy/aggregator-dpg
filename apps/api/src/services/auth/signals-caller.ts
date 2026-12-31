/**
 * Names the organisation and coordinator a signed-in coordinator's Signals
 * calls are made for (`@aggregator-dpg/api`).
 */

import type { FastifyBaseLogger } from 'fastify';
import type { SignalStackCoordinatorCaller } from '@aggregator-dpg/signalstack-writer/interface';
import { httpError } from '../../errors/http-error.js';
import { getUserStore } from '../user-store/index.js';
import type { AuthContext } from './access-token.js';

/**
 * Resolves who a Signals call is for: the coordinator, and its organisation
 * from the token or, when the token has none, from its row.
 *
 * @param auth - The approved coordinator.
 * @param log - Request logger.
 * @returns The two ids every Signals call names.
 * @throws {HttpError} DB_UNAVAILABLE when the row cannot be read; FORBIDDEN when the coordinator has no organisation.
 */
export async function signalsCaller(
  auth: AuthContext,
  log: FastifyBaseLogger,
): Promise<SignalStackCoordinatorCaller> {
  if (auth.orgId) return { actingOrgId: auth.orgId, coordinatorId: auth.userId };
  const row = await getUserStore().findById(auth.userId);
  if (!row.ok) {
    log.error({ status: 'failure', sub: 'userStore.findById', code: row.error.code });
    throw httpError('DB_UNAVAILABLE', { fields: { sub_operation: 'userStore.findById' } });
  }
  if (!row.value?.parentOrgId) {
    log.warn({ status: 'failure', reason: 'coordinator_without_org' });
    throw httpError('FORBIDDEN', { detail: 'This account does not belong to an organisation.' });
  }
  return { actingOrgId: row.value.parentOrgId, coordinatorId: auth.userId };
}
