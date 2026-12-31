/**
 * The aggregator consent config (`schemas/aggregator/consent.json` under `config/`)
 * in the UI language (signals-dpg#1277), shared by the registration pages and
 * the bulk-upload attestation.
 *
 * @module apps/web/src/lib/consent-translation.server
 */
import 'server-only';
import { loadConsentConfig, loadConsentTranslation } from '@aggregator-dpg/config-loader/fs';
import { ConsentLocaleFileSchema, localiseConsent } from '@aggregator-dpg/network-config/labels';
import { DEFAULT_LOCALE } from '@/i18n/config';
import { requestLocale } from '@/i18n/request-locale.server';
import { logger } from './logger';

/**
 * Loads the consent config in the UI language (signals-dpg#1277): each
 * audience's documents with the translation laid over the versions it has.
 * English, or a language with no translation, returns the config unchanged.
 *
 * @param network - Network id.
 * @param brand - Optional brand folder.
 * @returns The consent config, translated where possible.
 */
export async function loadTranslatedConsentConfig(
  network: string,
  brand: string | undefined,
): Promise<Awaited<ReturnType<typeof loadConsentConfig>>> {
  const cfg = await loadConsentConfig(network, brand);
  const locale = await requestLocale();
  if (locale === DEFAULT_LOCALE) return cfg;
  let translation: Record<string, unknown> | null;
  try {
    translation = await loadConsentTranslation(network, locale, brand);
  } catch (err) {
    // A broken translation must never hide the English consent text.
    logger.warn({
      operation: 'loadTranslatedConsentConfig',
      status: 'failure',
      error: err instanceof Error ? err.message : String(err),
      error_type: err instanceof Error ? err.constructor.name : 'Unknown',
      network,
      brand,
      locale,
    });
    return cfg;
  }
  const audiences = translation?.['audiences'];
  if (typeof audiences !== 'object' || audiences === null) return cfg;
  const byAudience = new Map(Object.entries(audiences));
  return {
    ...cfg,
    audiences: {
      org: localiseConsent(cfg.audiences.org, consentText(byAudience.get('org'))),
      aggregator: localiseConsent(
        cfg.audiences.aggregator,
        consentText(byAudience.get('aggregator')),
      ),
    },
  };
}

/**
 * Reads one audience of a consent translation, or undefined when its shape is wrong.
 *
 * @param value - The audience entry of the translation file.
 * @returns The parsed `{ documents }`, or undefined when its shape is wrong.
 */
function consentText(value: unknown): Parameters<typeof localiseConsent>[1] {
  const parsed = ConsentLocaleFileSchema.safeParse(value);
  return parsed.success ? parsed.data : undefined;
}
