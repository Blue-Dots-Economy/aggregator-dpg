/**
 * Turns an onboard's accepted consent points into the account and profile
 * consents Signals takes, in the signalstack-writer package. Internal to the
 * package; shared by the HTTP and in-memory writers so both refuse the same input.
 */

import { ValidationError } from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

import type { SignalStackOnboardParticipantInput } from './interface.js';

/** The consent document each compliance key is versioned by. */
const CONSENT_DOCUMENT_FOR: Readonly<Record<string, 'terms' | 'privacy' | 'profile_creation'>> = {
  user_terms: 'terms',
  user_privacy: 'privacy',
  profile_creation: 'profile_creation',
};

/** An account-level consent as `POST /accounts` takes it. */
export interface AccountConsent {
  type: 'platform_terms' | 'privacy';
  version: number;
}

/** A profile consent as `POST /items` takes it. */
export interface ItemConsent {
  category: 'profile_creation';
  version: number;
  brand?: string;
}

/**
 * Turns the accepted consent points into the account and profile consents.
 *
 * Fails closed: a declined point, terms without privacy (or the reverse), or
 * a point whose document version is unknown is refused before Signals is
 * called. `profile_creation` is ignored for `account_only`.
 */
export function resolveConsents(
  input: SignalStackOnboardParticipantInput,
): Result<{ account?: AccountConsent[]; item?: ItemConsent }, BaseError> {
  const entries = input.compliance ?? [];
  if (entries.some((e) => !e.value)) {
    return err(
      new ValidationError('a consent point was declined', { code: 'SIGNALSTACK_CONSENT_DECLINED' }),
    );
  }
  const withItem = (input.submit_mode ?? 'with_item') === 'with_item';
  const keys = new Set(
    entries.map((e) => e.key).filter((key) => withItem || key !== 'profile_creation'),
  );
  const unknown = [...keys].filter((key) => !Object.hasOwn(CONSENT_DOCUMENT_FOR, key));
  if (unknown.length > 0) {
    return err(
      new ValidationError(`unknown consent point: ${unknown.join(', ')}`, {
        code: 'SIGNALSTACK_INPUT_INVALID',
      }),
    );
  }
  if (keys.has('user_terms') !== keys.has('user_privacy')) {
    return err(
      new ValidationError('user_terms and user_privacy must be sent together', {
        code: 'SIGNALSTACK_INPUT_INVALID',
      }),
    );
  }

  const versions = input.consentVersions ?? {};
  const { terms, privacy, profile_creation: profileCreation, brand } = versions;
  const missing = [...keys].filter((key) => {
    const document = CONSENT_DOCUMENT_FOR[key];
    return document === undefined || typeof versions[document] !== 'number';
  });
  if (
    missing.length > 0 ||
    (keys.has('user_terms') && (terms === undefined || privacy === undefined))
  ) {
    return err(
      new ValidationError(`no current consent version for: ${missing.join(', ')}`, {
        code: 'SIGNALSTACK_CONSENT_VERSION_MISSING',
        details: { missing },
      }),
    );
  }
  return ok({
    ...(keys.has('user_terms') && terms !== undefined && privacy !== undefined
      ? {
          account: [
            { type: 'platform_terms', version: terms },
            { type: 'privacy', version: privacy },
          ],
        }
      : {}),
    ...(keys.has('profile_creation') && profileCreation !== undefined
      ? {
          item: {
            category: 'profile_creation',
            version: profileCreation,
            ...(brand ? { brand } : {}),
          },
        }
      : {}),
  });
}
