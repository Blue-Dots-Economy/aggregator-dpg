/**
 * The UI language of the current request, for server code that is also run
 * outside a request (`apps/web`).
 *
 * @module apps/web/src/i18n/request-locale.server
 */
import 'server-only';
import { getLocale } from 'next-intl/server';
import { DEFAULT_LOCALE } from './config';

/**
 * Returns the request's UI language, or the default language outside a
 * request scope, where next-intl has none (build time, scripts).
 *
 * @returns The language code.
 */
export async function requestLocale(): Promise<string> {
  try {
    return await getLocale();
  } catch {
    // Outside a request scope there is no user language: use the default.
    return DEFAULT_LOCALE;
  }
}
