/**
 * Browser-side helpers for the Exchange screens.
 *
 * @module apps/web/src/lib/exchange-client
 */

import type { ConsoleError } from './console-client';
import { plainErrorKey } from './console-errors';

/** The BFF path of the Exchange routes. */
export const EXCHANGE_BFF = '/api/console/exchange';

/** The console page that lists exchanges. */
export const EXCHANGE_HREF = '/console/exchange';

/**
 * What to show for a failed call: the API's own message, else a translated one.
 *
 * @param r - The failed result.
 * @param t - `useTranslations('console')`.
 * @returns The text.
 */
export function exchangeErrorText(
  r: { status: number; error: ConsoleError },
  t: (key: string) => string,
): string {
  return r.error.message ?? t(plainErrorKey(r, 'exchange'));
}
