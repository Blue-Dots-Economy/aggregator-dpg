/**
 * Current participant consent versions, read from the participant consent
 * document, in the network-config package. The api and the worker send these
 * versions to Signals with every consent a participant accepts.
 */

import type { ParticipantConsentDoc } from './interface.js';

/**
 * The current version of each participant consent document, and the brand
 * whose text was shown.
 *
 * A version is absent when the document does not define it, or when the
 * document could not be loaded. Callers must not guess a missing version.
 */
export interface ParticipantConsentVersions {
  /** Current terms version. */
  terms?: number;
  /** Current privacy notice version. */
  privacy?: number;
  /** Current profile-creation statement version. */
  profile_creation?: number;
  /** The deployment's brand (`AGGREGATOR_BRAND`), when it has one. */
  brand?: string;
}

/**
 * Reads the current consent versions from the participant consent document.
 *
 * @param doc - `ResolvedNetworkConfig.participantConsent`; `undefined` when it failed to load.
 * @param brand - The deployment's brand, or `null` when it has none.
 * @returns The versions the document defines; an empty object (plus brand) when `doc` is absent.
 */
export function participantConsentVersions(
  doc: ParticipantConsentDoc | undefined,
  brand: string | null,
): ParticipantConsentVersions {
  const documents = doc?.documents;
  return {
    ...(documents?.terms ? { terms: documents.terms.current_version } : {}),
    ...(documents?.privacy ? { privacy: documents.privacy.current_version } : {}),
    ...(documents?.profile_creation
      ? { profile_creation: documents.profile_creation.current_version }
      : {}),
    ...(brand ? { brand } : {}),
  };
}
