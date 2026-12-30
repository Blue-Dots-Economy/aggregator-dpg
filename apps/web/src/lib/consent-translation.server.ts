/**
 * The aggregator consent config (`schemas/aggregator/consent.json` under `config/`)
 * in the UI language (signals-dpg#1277), shared by the registration pages and
 * the bulk-upload attestation.
 *
 * @module apps/web/src/lib/consent-translation.server
 */
import 'server-only';
import { loadConsentConfig, loadConsentTranslation } from '@aggregator-dpg/config-loader/fs';
import { localiseConsent } from '@aggregator-dpg/network-config/labels';
import { getLocale } from 'next-intl/server';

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
  let locale = 'en';
  try {
    locale = await getLocale();
  } catch {
    // Outside a request scope there is no user language; show English.
    return cfg;
  }
  const translation = await loadConsentTranslation(network, locale, brand);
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
 * Reads one audience of a consent translation as `{ documents }`, or undefined.
 *
 * @param value - The audience entry of the translation file.
 */
function consentText(value: unknown): Parameters<typeof localiseConsent>[1] {
  if (typeof value !== 'object' || value === null || !('documents' in value)) return undefined;
  const documents = value.documents;
  if (typeof documents !== 'object' || documents === null) return undefined;
  const out: NonNullable<Parameters<typeof localiseConsent>[1]>['documents'] = {};
  for (const [doc, versions] of Object.entries(documents)) {
    if (typeof versions !== 'object' || versions === null) continue;
    const byVersion: Record<string, { title?: string; content?: string }> = {};
    for (const [version, text] of Object.entries(versions)) {
      if (typeof text !== 'object' || text === null) continue;
      const title = 'title' in text && typeof text.title === 'string' ? text.title : undefined;
      const content =
        'content' in text && typeof text.content === 'string' ? text.content : undefined;
      byVersion[version] = { ...(title ? { title } : {}), ...(content ? { content } : {}) };
    }
    out[doc] = byVersion;
  }
  return { documents: out };
}
