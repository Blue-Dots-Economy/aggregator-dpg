/**
 * The participant consent versions this deployment shows, in the api app.
 * Registration links send them with the consent a participant accepts, and
 * bulk uploads carry them in the queue job so every row sends the same ones.
 */

import {
  participantConsentVersions,
  type ParticipantConsentVersions,
} from '@aggregator-dpg/network-config/consent-versions';
import type { ResolvedNetworkConfig } from '@aggregator-dpg/network-config/interface';
import { resolveActiveNetwork } from '@aggregator-dpg/network-config/paths';

/**
 * Reads the current consent versions from the loaded participant consent
 * document, with the deployment's brand.
 *
 * A version the document does not define is left out; the Signals writer then
 * refuses a consent that needs it, so no version is ever guessed.
 *
 * @param cfg - The resolved network config.
 */
export function consentVersionsFor(cfg: ResolvedNetworkConfig): ParticipantConsentVersions {
  return participantConsentVersions(cfg.participantConsent, resolveActiveNetwork().brand ?? null);
}
