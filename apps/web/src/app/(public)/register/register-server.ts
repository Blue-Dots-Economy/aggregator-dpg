/**
 * Server-only helpers shared by `/register` and `/register/owner` for loading
 * the org schema and consent content.
 *
 * @module apps/web/src/app/(public)/register/register-server
 */

import 'server-only';
import { loadConsentConfig, loadConsentTranslation } from '@aggregator-dpg/config-loader/fs';
import { localiseConsent } from '@aggregator-dpg/network-config/labels';
import { getLocale } from 'next-intl/server';
import { logger } from '../../../lib/logger';
import type { ConsentDocContent } from '../../../components/consent/consent-types';

/**
 * Loads the consent config in the UI language (signals-dpg#1277): each
 * audience's documents with the translation laid over the versions it has.
 * English, or a language with no translation, returns the config unchanged.
 *
 * @param network - Network id.
 * @param brand - Optional brand folder.
 * @returns The consent config, translated where possible.
 */
async function translatedConsentConfig(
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

/**
 * Loads the current consent documents for the `aggregator` and `org` audiences.
 *
 * @returns `aggregator` and `org` {@link ConsentDocContent}, or `null` if the
 *   config is missing or invalid.
 */
export async function loadConsentContent(): Promise<{
  aggregator: ConsentDocContent;
  org: ConsentDocContent;
} | null> {
  const network = process.env.AGGREGATOR_NETWORK?.trim() || 'blue_dot';
  const brand = process.env.AGGREGATOR_BRAND?.trim() || undefined;
  try {
    const cfg = await translatedConsentConfig(network, brand);

    const pickDoc = (doc: {
      current_version: number;
      versions: Array<{ version: number; title: string; content: string; effective_from: string }>;
    }): { version: number; title: string; content: string } => {
      const found = doc.versions.find((v) => v.version === doc.current_version);
      if (!found) throw new Error(`current_version ${doc.current_version} not found in versions`);
      return { version: found.version, title: found.title, content: found.content };
    };

    return {
      aggregator: {
        terms: pickDoc(cfg.audiences.aggregator.documents.terms),
        privacy: pickDoc(cfg.audiences.aggregator.documents.privacy),
      },
      org: {
        terms: pickDoc(cfg.audiences.org.documents.terms),
        privacy: pickDoc(cfg.audiences.org.documents.privacy),
      },
    };
  } catch (err) {
    logger.warn({
      operation: 'loadConsentContent',
      status: 'failure',
      error: err instanceof Error ? err.message : String(err),
      error_type: err instanceof Error ? err.constructor.name : 'Unknown',
      network,
      brand,
    });
    return null;
  }
}

/**
 * Loads the org-registration JSON Schema + UI schema, with the network's
 * domains filled in.
 *
 * @returns The parsed org schema pair, or `null` if the files are absent or
 *   unreadable (the owner route then returns 404).
 */
export { loadOrgSchema } from '../../../lib/org-schema.server';
