/**
 * Client calls for profile verification: the verify screen and saving ticks.
 *
 * @module apps/web/src/services/verification.service
 */

import {
  VerificationScreenSchema,
  VerifySaveResponseSchema,
  type VerificationScreen,
  type VerifySaveResponse,
} from '@aggregator-dpg/shared-primitives/profile-verification';
import { jsonFetch } from './http';

export { VerificationScreenSchema, type VerificationScreen, type VerifySaveResponse };

/** One save from the verify popup. */
export interface VerifySaveInput {
  /** Details to tick. */
  verify: string[];
  /** Details whose tick is removed. */
  revoke: string[];
  /** The screen's version; the API refuses the save if the profile changed since. */
  reviewVersion: string;
  /** The same key on a retry, so a save that already landed is answered, not repeated. */
  idempotencyKey: string;
}

const itemPath = (itemId: string) => `/api/participants/${encodeURIComponent(itemId)}`;

export const verificationService = {
  /** Reads one profile's fields and verification state for the verify popup. */
  screen(itemId: string): Promise<VerificationScreen> {
    return jsonFetch(`${itemPath(itemId)}/verification`, VerificationScreenSchema);
  },

  /** Saves the ticked and unticked details of what the screen showed. */
  verify(itemId: string, input: VerifySaveInput): Promise<VerifySaveResponse> {
    return jsonFetch(`${itemPath(itemId)}/verify`, VerifySaveResponseSchema, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Idempotency-Key': input.idempotencyKey },
      body: JSON.stringify({
        verify: input.verify,
        revoke: input.revoke,
        review_version: input.reviewVersion,
      }),
    });
  },
};
