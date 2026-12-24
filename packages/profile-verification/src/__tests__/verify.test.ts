import { describe, it, expect } from 'vitest';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import {
  buildProfileVerification,
  SignalStackWriterFake,
} from '@aggregator-dpg/signalstack-writer/testing';
import { CredentialServiceFake, FAKE_DID_HOST } from '../testing.js';
import { reviewVersion, verifyProfile, type VerifyProfileInput } from '../verify.js';

const COORDINATOR = { signalstackOrgId: 'org-sig-1', orgId: 'org-17', orgName: 'Example Org' };
const INPUT: VerifyProfileInput = {
  itemId: 'item-1',
  coordinator: COORDINATOR,
  source: 'individual',
  uploadId: null,
};
const NO_WAIT = { attempts: 2, delayMs: () => 0 };

function setup(verification = buildProfileVerification()) {
  const signals = new SignalStackWriterFake();
  signals.seed({
    profiles: [
      {
        item_id: 'item-1',
        created_by: 'u',
        item_network: 'blue_dot',
        item_domain: 'seeker',
        item_type: 'profile_1.0',
        acting_org_id: 'org-sig-1',
      },
    ],
    verifications: [{ item_id: 'item-1', verification }],
  });
  const credentials = new CredentialServiceFake();
  credentials.seed(['org-17']);
  return { signals, credentials, deps: { signals, credentials, retry: NO_WAIT } };
}

describe('verifyProfile', () => {
  it('signs the record in the organisation name and attaches it', async () => {
    const { deps, credentials, signals } = setup();
    const outcome = await verifyProfile(deps, INPUT);
    expect(outcome.kind).toBe('verified');

    const record = credentials.signed[0]?.record;
    expect(record).toMatchObject({
      '@context': [{ '@vocab': 'https://bluedotseconomy.org/ns/verification#' }],
      type: 'BlueDotsVerification',
      issuer: { id: `did:web:${FAKE_DID_HOST}:org-17`, name: 'Example Org' },
      organisationId: 'org-17',
      profileRef: 'item-1',
      profileType: 'seeker',
      attributes: {
        name: { hash: 'h-name', required: true },
        phone: { hash: 'h-phone', required: true },
      },
    });
    expect(String(record?.['id'])).toMatch(/^urn:uuid:[0-9a-f-]{36}$/);
    expect(String(record?.['issuedAt'])).toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/);
    expect(Object.keys(record ?? {})).not.toContain('version');

    expect(signals.attached[0]).toMatchObject({
      actingOrgId: 'org-sig-1',
      itemId: 'item-1',
      source: 'individual',
      uploadId: null,
    });
    expect(signals.attached[0]?.signedRecord['proof']).toBeDefined();
  });

  it('reads the profile with the reader and attaches with the signals writer', async () => {
    const { deps, signals } = setup();
    const reader = new SignalStackWriterFake();
    reader.seed({
      profiles: [
        {
          item_id: 'item-1',
          created_by: 'u',
          item_network: 'blue_dot',
          item_domain: 'seeker',
          item_type: 'profile_1.0',
          acting_org_id: 'org-sig-1',
        },
      ],
      verifications: [{ item_id: 'item-1', verification: buildProfileVerification() }],
    });
    const lookups: string[] = [];
    const read = reader.fetchDecryptedProfiles.bind(reader);
    reader.fetchDecryptedProfiles = async (q) => {
      lookups.push(q.itemIds.join(','));
      return read(q);
    };
    const outcome = await verifyProfile({ ...deps, reader }, INPUT);
    expect(outcome.kind).toBe('verified');
    expect(lookups).toEqual(['item-1']);
    expect(signals.attached).toHaveLength(1);
    expect(reader.attached).toHaveLength(0);
  });

  it('does not sign when a required field is missing', async () => {
    const { deps, credentials } = setup(
      buildProfileVerification({ missing_required: ['location'], to_sign: null }),
    );
    expect(await verifyProfile(deps, INPUT)).toEqual({
      kind: 'missing_required',
      fields: ['location'],
    });
    expect(credentials.signed).toHaveLength(0);
  });

  it('has nothing to check on a Verified profile with no new detail', async () => {
    const { deps } = setup(buildProfileVerification({ status: 'verified' }));
    expect(await verifyProfile(deps, INPUT)).toEqual({ kind: 'nothing_to_check' });
  });

  it('re-checks a Verified profile with a new detail', async () => {
    const { deps } = setup(
      buildProfileVerification({ status: 'verified', fields_to_check_again: ['email'] }),
    );
    expect((await verifyProfile(deps, INPUT)).kind).toBe('verified');
  });

  it('refuses a profile whose domain has verification off', async () => {
    const { deps } = setup(buildProfileVerification({ status: 'not_applicable' }));
    expect(await verifyProfile(deps, INPUT)).toEqual({ kind: 'not_verifiable' });
  });

  it('reports a profile the coordinator did not onboard as not found', async () => {
    const { deps } = setup();
    const outcome = await verifyProfile(deps, {
      ...INPUT,
      coordinator: { ...COORDINATOR, signalstackOrgId: 'org-other' },
    });
    expect(outcome).toEqual({ kind: 'not_found' });
  });

  it('stops when the profile changed after the coordinator reviewed it', async () => {
    const { deps, credentials } = setup();
    const outcome = await verifyProfile(deps, { ...INPUT, reviewVersion: 'stale' });
    expect(outcome).toEqual({ kind: 'details_changed', changedFields: [] });
    expect(credentials.signed).toHaveLength(0);
  });

  it('goes ahead when the review version matches', async () => {
    const { deps } = setup();
    const version = reviewVersion('item-1', buildProfileVerification());
    expect((await verifyProfile(deps, { ...INPUT, reviewVersion: version })).kind).toBe('verified');
  });

  it('retries a retryable signing failure', async () => {
    const { deps, credentials } = setup();
    credentials.failNextSign(new UpstreamError('vault', { code: 'SIGNING_FAILED' }));
    expect((await verifyProfile(deps, INPUT)).kind).toBe('verified');
  });

  it('does not retry an unknown DID', async () => {
    const { deps, credentials } = setup();
    credentials.failNextSign(new UpstreamError('no did', { code: 'SIGNER_NOT_FOUND' }));
    const outcome = await verifyProfile(deps, INPUT);
    expect(outcome.kind).toBe('signing_failed');
    expect(credentials.signed).toHaveLength(0);
  });

  it('gives up after the policy attempts', async () => {
    const { deps, credentials } = setup();
    for (let i = 0; i < 2; i++) {
      credentials.failNextSign(new UpstreamError('vault', { code: 'SIGNING_FAILED' }));
    }
    expect((await verifyProfile(deps, INPUT)).kind).toBe('signing_failed');
  });

  it('maps DETAILS_CHANGED from attach with its fields', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('409', {
        code: 'SIGNALSTACK_CONFLICT',
        details: { upstreamCode: 'DETAILS_CHANGED', changedFields: ['phone'] },
      }),
    );
    expect(await verifyProfile(deps, INPUT)).toEqual({
      kind: 'details_changed',
      changedFields: ['phone'],
    });
  });

  it('asks for a fresh check when Signals says the stored record is no longer active', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('409', {
        code: 'SIGNALSTACK_CONFLICT',
        details: { status: 409, upstreamCode: 'RECORD_NOT_ACTIVE' },
      }),
    );
    expect(await verifyProfile(deps, INPUT)).toEqual({
      kind: 'details_changed',
      changedFields: [],
    });
  });

  it('maps attach refusals to their outcomes', async () => {
    const cases = [
      ['NOT_VERIFIABLE', 'not_verifiable'],
      ['VERIFICATION_NOT_ENABLED', 'not_verifiable'],
      ['NOTHING_TO_CHECK', 'nothing_to_check'],
      ['ITEM_NOT_FOUND_OR_FORBIDDEN', 'not_found'],
      ['ACTING_ORG_TYPE_NOT_ALLOWED', 'forbidden'],
      ['INVALID_SIGNATURE', 'attach_rejected'],
      ['UNKNOWN_ISSUER', 'attach_rejected'],
      ['UNTRUSTED_ISSUER', 'attach_rejected'],
      ['INVALID_RECORD', 'attach_rejected'],
    ] as const;
    for (const [code, kind] of cases) {
      const { deps, signals } = setup();
      signals.failNextAttach(
        new UpstreamError('refused', {
          code: 'SIGNALSTACK_CONFLICT',
          details: { upstreamCode: code },
        }),
      );
      expect((await verifyProfile(deps, INPUT)).kind).toBe(kind);
    }
  });

  it('retries an attach when the issuer was unreachable', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('503', {
        code: 'SIGNALSTACK_SERVER_ERROR',
        details: { upstreamCode: 'ISSUER_UNREACHABLE' },
      }),
    );
    expect((await verifyProfile(deps, INPUT)).kind).toBe('verified');
  });

  it('retries a 5xx attach whatever its body says', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('500', {
        code: 'SIGNALSTACK_SERVER_ERROR',
        details: { status: 500, upstreamCode: 'NOT_VERIFIABLE' },
      }),
    );
    expect((await verifyProfile(deps, INPUT)).kind).toBe('verified');
  });

  it('reports a 5xx attach as failed, not refused, once retries run out', async () => {
    const { deps, signals } = setup();
    const down = new UpstreamError('500', {
      code: 'SIGNALSTACK_SERVER_ERROR',
      details: { status: 500, upstreamCode: 'NOT_VERIFIABLE' },
    });
    signals.failNextAttach(down);
    signals.failNextAttach(down);
    expect((await verifyProfile(deps, INPUT)).kind).toBe('attach_failed');
  });

  it('does not retry an attach that Signals refused', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('422', {
        code: 'SIGNALSTACK_UNPROCESSABLE',
        details: { upstreamCode: 'INVALID_SIGNATURE' },
      }),
    );
    const outcome = await verifyProfile(deps, INPUT);
    expect(outcome).toMatchObject({ kind: 'attach_rejected', upstreamCode: 'INVALID_SIGNATURE' });
    expect(signals.attached).toHaveLength(0);
  });

  it('reports attach_failed when a transient failure outlasts the retries', async () => {
    const { deps, signals } = setup();
    const down = () => new UpstreamError('503', { code: 'SIGNALSTACK_SERVER_ERROR' });
    signals.failNextAttach(down());
    signals.failNextAttach(down());
    signals.failNextAttach(down());
    expect((await verifyProfile(deps, INPUT)).kind).toBe('attach_failed');
  });

  it('reports a failed lookup', async () => {
    const { deps } = setup();
    const outcome = await verifyProfile(deps, {
      ...INPUT,
      coordinator: { ...COORDINATOR, signalstackOrgId: '' },
    });
    expect(outcome.kind).toBe('lookup_failed');
  });
});

describe('reviewVersion', () => {
  it('ignores field order but changes with any hash or missing field', () => {
    const base = buildProfileVerification();
    const reordered = buildProfileVerification({
      to_sign: {
        attributes: {
          phone: { hash: 'h-phone', required: true },
          name: { hash: 'h-name', required: true },
        },
      },
    });
    const changed = buildProfileVerification({
      to_sign: {
        attributes: {
          name: { hash: 'h-name', required: true },
          phone: { hash: 'h-phone-2', required: true },
        },
      },
    });
    expect(reviewVersion('item-1', reordered)).toBe(reviewVersion('item-1', base));
    expect(reviewVersion('item-1', changed)).not.toBe(reviewVersion('item-1', base));
    expect(reviewVersion('item-2', base)).not.toBe(reviewVersion('item-1', base));
  });
});
