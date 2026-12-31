/**
 * The UI language of the current request, for server code that is also run
 * outside a request (`apps/web`).
 *
 * @module apps/web/src/i18n/request-locale.server
 */
import 'server-only';
import { unstable_rethrow } from 'next/navigation';
import { getLocale } from 'next-intl/server';
import { DEFAULT_LOCALE } from './config';
import { logger } from '../lib/logger';

/**
 * Returns the request's UI language, or the default language outside a
 * request scope, where next-intl has none (build time, scripts).
 *
 * @returns The language code.
 */
export async function requestLocale(): Promise<string> {
  try {
    return await getLocale();
  } catch (err) {
    // Let Next's own signals through (e.g. "this page is dynamic"), so a
    // page is never pre-rendered in the default language by mistake.
    unstable_rethrow(err);
    // Outside a request scope there is no user language: use the default.
    logger.debug({
      operation: 'requestLocale',
      status: 'skipped',
      error: err instanceof Error ? err.message : String(err),
      locale: DEFAULT_LOCALE,
    });
    return DEFAULT_LOCALE;
  }
}
