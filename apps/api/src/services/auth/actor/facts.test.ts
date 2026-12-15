/**
 * Unit tests for the actor facts.
 *
 * @module apps/api/services/auth/actor/facts.test
 */
import { describe, it, expect } from 'vitest';
import { isNetworkAdmin, networkRootOrgId } from './facts.js';
import {
  buildAdminActor,
  buildCoordinatorActor,
  buildNetworkAdminActor,
  NETWORK_ROOT_ORG_ID,
} from './testing.js';

describe('networkRootOrgId / isNetworkAdmin', () => {
  it('returns the root for its owner', () => {
    const actor = buildNetworkAdminActor();
    expect(networkRootOrgId(actor)).toBe(NETWORK_ROOT_ORG_ID);
    expect(isNetworkAdmin(actor)).toBe(true);
  });

  it('returns nothing for an admin owning only aggregator orgs', () => {
    expect(networkRootOrgId(buildAdminActor())).toBeUndefined();
    expect(isNetworkAdmin(buildAdminActor())).toBe(false);
  });

  it('returns nothing for a coordinator', () => {
    expect(networkRootOrgId(buildCoordinatorActor())).toBeUndefined();
    expect(isNetworkAdmin(buildCoordinatorActor())).toBe(false);
  });

  it('returns nothing for a member, not owner, of the root', () => {
    const member = buildAdminActor({
      orgs: [
        {
          id: NETWORK_ROOT_ORG_ID,
          orgType: 'network_facilitator',
          relation: 'member',
          isDefault: false,
        },
      ],
    });
    expect(networkRootOrgId(member)).toBeUndefined();
    expect(isNetworkAdmin(member)).toBe(false);
  });
});
