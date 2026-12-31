/**
 * Who may use the Exchange pages and their BFF routes. Server-only.
 *
 * The caller needs capability `exchange.operate` and the Exchange feature
 * must be on. With access control off there are no capabilities, so only the
 * network admin qualifies, as in the API's `/v1/exchange/*` routes. Pages answer
 * `notFound()` and routes 404 otherwise.
 *
 * @module apps/web/src/lib/exchange-access.server
 */

import 'server-only';
import { notFound } from 'next/navigation';
import { getConsoleActor } from './console-actor';
import { exchangeEnabled } from './features.server';

/** The capability the Exchange screens and routes need. */
export const EXCHANGE_CAPABILITY = 'exchange.operate';

/** The parts of `read/me` {@link canOperateExchange} reads. */
interface OperatorSource {
  capabilities?: readonly string[] | null | undefined;
  is_network_admin: boolean;
}

/**
 * Whether a console user may operate exchanges, from their `read/me`.
 *
 * @param me - The user's capabilities and network-admin flag.
 * @returns True with capability `exchange.operate`; with access control off
 *   (no capabilities), true only for the network admin.
 */
export function canOperateExchange(me: OperatorSource): boolean {
  if (me.capabilities == null) return me.is_network_admin;
  return me.capabilities.includes(EXCHANGE_CAPABILITY);
}

/**
 * Whether the signed-in console user may operate exchanges here.
 *
 * @returns True when the feature is on and the caller holds the capability.
 */
export async function mayOperateExchange(): Promise<boolean> {
  if (!(await exchangeEnabled())) return false;
  const actor = await getConsoleActor();
  return actor.ok && canOperateExchange(actor.me);
}

/**
 * Guards an Exchange page.
 *
 * @throws Navigation (`notFound()`) when the caller may not operate exchanges.
 */
export async function requireExchangeOperator(): Promise<void> {
  if (!(await mayOperateExchange())) notFound();
}
