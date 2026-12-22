import { describe, it, expect } from 'vitest';
import { participantConsentVersions } from '../consent-versions.js';
import type { ParticipantConsentDoc } from '../interface.js';

const DOC: ParticipantConsentDoc = {
  documents: {
    terms: { current_version: 3, versions: [] },
    privacy: { current_version: 2, versions: [] },
    profile_creation: { current_version: 5, versions: [] },
  },
};

describe('participantConsentVersions', () => {
  it('reads each current version and the brand', () => {
    expect(participantConsentVersions(DOC, 'alimco')).toEqual({
      terms: 3,
      privacy: 2,
      profile_creation: 5,
      brand: 'alimco',
    });
  });

  it('omits versions the document does not define, and a missing brand', () => {
    expect(
      participantConsentVersions(
        { documents: { terms: { current_version: 1, versions: [] } } },
        null,
      ),
    ).toEqual({ terms: 1 });
  });

  it('returns no versions when the document did not load', () => {
    expect(participantConsentVersions(undefined, null)).toEqual({});
  });
});
