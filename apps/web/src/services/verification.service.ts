/**
 * Client calls for profile verification: the verify screen and the Verify click.
 *
 * @module apps/web/src/services/verification.service
 */

import { z } from 'zod';
import {
  VerificationScreenSchema,
  type VerificationScreen,
} from '@aggregator-dpg/shared-primitives/profile-verification';
import { jsonFetch } from './http';

export { VerificationScreenSchema, type VerificationScreen };

/** Result of a successful Verify click. */
export const VerifyResultSchema = z.object({
  status: z.literal('verified'),
  verified_at: z.string(),
});
export type VerifyResult = z.infer<typeof VerifyResultSchema>;

const itemPath = (itemId: string) => `/api/participants/${encodeURIComponent(itemId)}`;

export const verificationService = {
  /** Reads one profile's fields and verification state for the verify popup. */
  screen(itemId: string): Promise<VerificationScreen> {
    return jsonFetch(`${itemPath(itemId)}/verification`, VerificationScreenSchema);
  },

  /** Verifies exactly what the screen showed; the API refuses if the profile changed since. */
  verify(itemId: string, reviewVersion: string): Promise<VerifyResult> {
    return jsonFetch(`${itemPath(itemId)}/verify`, VerifyResultSchema, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ review_version: reviewVersion }),
    });
  },
};
