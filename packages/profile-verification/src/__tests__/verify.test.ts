import { describe, it, expect } from 'vitest';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import {
  buildProfileVerification,
  SignalStackWriterFake,
} from '@aggregator-dpg/signalstack-writer/testing';
import { CredentialServiceFake, FAKE_DID_HOST } from '../testing.js';
import { reviewVersion, verifyProfile, type VerifyProfileInput } from '../verify.js';

const COORDINATOR = { coordinatorId: 'coord-1', orgId: 'org-17', orgName: 'Example Org' };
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
        acting_org_id: 'org-17',
        coordinator_id: 'coord-1',
      },
    ],
    verifications: [{ item_id: 'item-1', verification }],
  });
  const credentials = new CredentialServiceFake();
  credentials.seed(['org-17']);
  return { signals, credentials, deps: { signals, credentials, retry: NO_WAIT } };
}

const REQUIRED_FOUR = buildProfileVerification({
  required: ['name', 'dob', 'phone', 'address'],
  optional: ['email'],
  fields: {
    name: { state: 'not_checked', required: true },
    dob: { state: 'not_checked', required: true },
    phone: { state: 'not_checked', required: true },
    address: { state: 'not_checked', required: true },
    email: { state: 'not_checked', required: false },
  },
  current: {
    name: { hash: 'h-name', required: true },
    dob: { hash: 'h-dob', required: true },
    phone: { hash: 'h-phone', required: true },
    address: { hash: 'h-address', required: true },
    email: { hash: 'h-email', required: false },
  },
});

/** The REQUIRED_FOUR profile with the named fields already ticked and the given status. */
function ticked(names: string[], status: 'pending' | 'verified' = 'pending') {
  const fields = Object.fromEntries(
    Object.entries(REQUIRED_FOUR.fields).map(([f, v]) => [
      f,
      names.includes(f) ? { ...v, state: 'verified' as const } : v,
    ]),
  );
  return buildProfileVerification({
    ...REQUIRED_FOUR,
    fields,
    status,
    verified_at: status === 'verified' ? '2026-02-01T00:00:00Z' : null,
  });
}

describe('verifyProfile', () => {
  it('signs every filled field in the organisation name when no lists are sent', async () => {
    const { deps, credentials, signals } = setup();
    const outcome = await verifyProfile(deps, INPUT);
    expect(outcome).toMatchObject({
      kind: 'saved',
      status: 'verified',
      signed: true,
      verifiedFields: ['name', 'phone'],
      missingRequired: [],
    });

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
    expect(outcome).toMatchObject({ signedAt: record?.['issuedAt'] });

    expect(signals.attached[0]).toMatchObject({
      actingOrgId: 'org-17',
      coordinatorId: 'coord-1',
      itemId: 'item-1',
      source: 'individual',
      uploadId: null,
      verify: { name: 'h-name', phone: 'h-phone' },
      revoke: [],
    });
    expect(signals.attached[0]?.signedRecord?.['proof']).toBeDefined();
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
          acting_org_id: 'org-17',
          coordinator_id: 'coord-1',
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
    expect(outcome.kind).toBe('saved');
    expect(lookups).toEqual(['item-1']);
    expect(signals.attached).toHaveLength(1);
    expect(reader.attached).toHaveLength(0);
  });

  it('saves part-way without signing', async () => {
    const { deps, credentials, signals } = setup(REQUIRED_FOUR);
    const outcome = await verifyProfile(deps, { ...INPUT, verify: ['name', 'dob'] });
    expect(outcome).toMatchObject({
      kind: 'saved',
      status: 'pending',
      signed: false,
      signedAt: null,
      verifiedFields: ['dob', 'name'],
    });
    expect(credentials.signed).toHaveLength(0);
    expect(signals.attached[0]?.signedRecord).toBeUndefined();
    expect(signals.attached[0]?.verify).toEqual({ dob: 'h-dob', name: 'h-name' });
  });

  it('signs every ticked field, old and new, once the last required field is ticked', async () => {
    const { deps, credentials } = setup(ticked(['name', 'dob']));
    const outcome = await verifyProfile(deps, { ...INPUT, verify: ['phone', 'address'] });
    expect(outcome).toMatchObject({ status: 'verified', signed: true });
    expect(Object.keys(credentials.signed[0]?.record['attributes'] ?? {}).sort()).toEqual([
      'address',
      'dob',
      'name',
      'phone',
    ]);
  });

  it('signs again without an optional field whose tick is removed', async () => {
    const { deps, credentials, signals } = setup(
      ticked(['name', 'dob', 'phone', 'address', 'email'], 'verified'),
    );
    const outcome = await verifyProfile(deps, { ...INPUT, revoke: ['email'] });
    expect(outcome).toMatchObject({ status: 'verified', signed: true });
    expect(credentials.signed[0]?.record['attributes']).not.toHaveProperty('email');
    expect(signals.attached[0]?.revoke).toEqual(['email']);
  });

  it('goes back to Pending, unsigned, when a required tick is removed', async () => {
    const { deps, credentials } = setup(ticked(['name', 'dob', 'phone', 'address'], 'verified'));
    const outcome = await verifyProfile(deps, { ...INPUT, revoke: ['phone'] });
    expect(outcome).toMatchObject({ status: 'pending', signed: false, signedAt: null });
    expect(credentials.signed).toHaveLength(0);
  });

  it('ticks and removes ticks in one save', async () => {
    const { deps, signals, credentials } = setup(ticked(['name', 'dob', 'address']));
    const outcome = await verifyProfile(deps, {
      ...INPUT,
      verify: ['email', 'phone'],
      revoke: ['address'],
    });
    expect(outcome).toMatchObject({ status: 'pending', signed: false });
    expect(signals.attached).toHaveLength(1);
    expect(signals.attached[0]).toMatchObject({
      verify: { email: 'h-email', phone: 'h-phone' },
      revoke: ['address'],
    });
    expect(credentials.signed).toHaveLength(0);
  });

  it('answers a save that changes nothing without calling Signals', async () => {
    const { deps, signals } = setup(ticked(['name', 'dob', 'phone', 'address'], 'verified'));
    const outcome = await verifyProfile(deps, { ...INPUT, verify: ['name'], revoke: ['email'] });
    expect(outcome).toMatchObject({
      kind: 'saved',
      status: 'verified',
      signed: false,
      signedAt: '2026-02-01T00:00:00Z',
      verifiedFields: ['address', 'dob', 'name', 'phone'],
    });
    expect(signals.attached).toHaveLength(0);
  });

  it('signs a Pending profile whose required details are all already ticked', async () => {
    const { deps, signals, credentials } = setup(ticked(['name', 'dob', 'phone', 'address']));
    const outcome = await verifyProfile(deps, { ...INPUT, verify: [], revoke: [] });
    expect(outcome).toMatchObject({ kind: 'saved', status: 'verified', signed: true });
    expect(credentials.signed).toHaveLength(1);
    expect(signals.attached[0]).toMatchObject({ verify: {}, revoke: [] });
    expect(signals.attached[0]?.signedRecord).toBeDefined();
  });

  it('re-ticks a field the participant edited', async () => {
    const edited = ticked(['name', 'dob', 'phone']);
    const { deps, signals } = setup(
      buildProfileVerification({
        ...edited,
        fields: { ...edited.fields, address: { state: 'check_again', required: true } },
      }),
    );
    const outcome = await verifyProfile(deps, { ...INPUT, verify: ['address'] });
    expect(outcome).toMatchObject({ status: 'verified', signed: true });
    expect(signals.attached[0]?.verify).toEqual({ address: 'h-address' });
  });

  it('keeps ticks and stays Pending when a required field is empty', async () => {
    const { deps, credentials } = setup(
      buildProfileVerification({
        fields: {
          name: { state: 'not_checked', required: true },
          phone: { state: 'not_added', required: true },
        },
        current: { name: { hash: 'h-name', required: true } },
      }),
    );
    const outcome = await verifyProfile(deps, INPUT);
    expect(outcome).toMatchObject({
      status: 'pending',
      signed: false,
      verifiedFields: ['name'],
      missingRequired: ['phone'],
    });
    expect(credentials.signed).toHaveLength(0);
  });

  it('refuses a field in both lists, or one that is not a verification field', async () => {
    const { deps } = setup(REQUIRED_FOUR);
    expect(
      await verifyProfile(deps, { ...INPUT, verify: ['name', 'shoe_size'], revoke: ['name'] }),
    ).toEqual({ kind: 'invalid_request', fields: ['name', 'shoe_size'] });
  });

  it('refuses a tick on an empty field', async () => {
    const { deps, signals } = setup();
    expect(await verifyProfile(deps, { ...INPUT, verify: ['email'] })).toEqual({
      kind: 'missing_value',
      fields: ['email'],
    });
    expect(signals.attached).toHaveLength(0);
  });

  it('removes the tick of an edited detail without signing and keeps the status', async () => {
    const all = ticked(['name', 'dob', 'phone', 'address'], 'verified');
    const { deps, signals, credentials } = setup(
      buildProfileVerification({
        ...all,
        fields: { ...all.fields, email: { state: 'check_again', required: false } },
      }),
    );
    const outcome = await verifyProfile(deps, { ...INPUT, revoke: ['email'] });
    expect(outcome).toMatchObject({ kind: 'saved', status: 'verified', signed: false });
    expect(signals.attached[0]).toMatchObject({ verify: {}, revoke: ['email'] });
    expect(signals.attached[0]?.signedRecord).toBeUndefined();
    expect(credentials.signed).toHaveLength(0);
  });

  it('ignores a removed tick on a field with no tick', async () => {
    const { deps, signals } = setup(REQUIRED_FOUR);
    const outcome = await verifyProfile(deps, { ...INPUT, verify: ['name'], revoke: ['email'] });
    expect(outcome).toMatchObject({ kind: 'saved' });
    expect(signals.attached[0]?.revoke).toEqual([]);
  });

  it('derives the Signals retry key from the caller key and the body', async () => {
    const first = setup(REQUIRED_FOUR);
    await verifyProfile(first.deps, { ...INPUT, verify: ['name'], idempotencyKey: 'k-1' });
    const second = setup(REQUIRED_FOUR);
    await verifyProfile(second.deps, { ...INPUT, verify: ['dob'], idempotencyKey: 'k-1' });
    const keyA = first.signals.attached[0]?.idempotencyKey;
    expect(keyA).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(keyA).not.toBe('k-1');
    expect(second.signals.attached[0]?.idempotencyKey).not.toBe(keyA);
  });

  it('refuses a profile whose domain has verification off', async () => {
    const { deps } = setup(buildProfileVerification({ status: 'not_applicable' }));
    expect(await verifyProfile(deps, INPUT)).toEqual({ kind: 'not_verifiable' });
  });

  it('reports a profile the coordinator did not onboard as not found', async () => {
    const { deps } = setup();
    const outcome = await verifyProfile(deps, {
      ...INPUT,
      coordinator: { ...COORDINATOR, coordinatorId: 'coord-other' },
    });
    expect(outcome).toEqual({ kind: 'not_found' });
  });

  it('stops when the profile changed after the coordinator reviewed it', async () => {
    const { deps, credentials } = setup();
    const outcome = await verifyProfile(deps, { ...INPUT, reviewVersion: 'stale' });
    expect(outcome).toEqual({ kind: 'details_changed', source: 'review', changedFields: [] });
    expect(credentials.signed).toHaveLength(0);
  });

  it('goes ahead when the review version matches', async () => {
    const { deps } = setup();
    const version = reviewVersion('item-1', buildProfileVerification());
    expect((await verifyProfile(deps, { ...INPUT, reviewVersion: version })).kind).toBe('saved');
  });

  it('retries a retryable signing failure', async () => {
    const { deps, credentials } = setup();
    credentials.failNextSign(new UpstreamError('vault', { code: 'SIGNING_FAILED' }));
    expect((await verifyProfile(deps, INPUT)).kind).toBe('saved');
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
      source: 'signals',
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
      source: 'signals',
      changedFields: [],
    });
  });

  it('maps attach refusals to their outcomes', async () => {
    const cases = [
      ['NOT_VERIFIABLE', 'not_verifiable'],
      ['VERIFICATION_NOT_ENABLED', 'not_verifiable'],
      ['NOTHING_TO_CHECK', 'attach_rejected'],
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
    expect((await verifyProfile(deps, INPUT)).kind).toBe('saved');
  });

  it('retries a 5xx attach whatever its body says', async () => {
    const { deps, signals } = setup();
    signals.failNextAttach(
      new UpstreamError('500', {
        code: 'SIGNALSTACK_SERVER_ERROR',
        details: { status: 500, upstreamCode: 'NOT_VERIFIABLE' },
      }),
    );
    expect((await verifyProfile(deps, INPUT)).kind).toBe('saved');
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
      coordinator: { ...COORDINATOR, orgId: '' },
    });
    expect(outcome.kind).toBe('lookup_failed');
  });
});

describe('reviewVersion', () => {
  it('ignores field order but changes with any hash, state or status', () => {
    const base = buildProfileVerification();
    const reordered = buildProfileVerification({
      fields: {
        email: { state: 'not_added', required: false },
        phone: { state: 'not_checked', required: true },
        name: { state: 'not_checked', required: true },
      },
    });
    const newHash = buildProfileVerification({
      current: {
        name: { hash: 'h-name', required: true },
        phone: { hash: 'h-phone-2', required: true },
      },
    });
    const newState = buildProfileVerification({
      fields: { ...base.fields, name: { state: 'verified', required: true } },
    });
    const newStatus = buildProfileVerification({ status: 'verified' });
    expect(reviewVersion('item-1', reordered)).toBe(reviewVersion('item-1', base));
    for (const changed of [newHash, newState, newStatus]) {
      expect(reviewVersion('item-1', changed)).not.toBe(reviewVersion('item-1', base));
    }
    expect(reviewVersion('item-2', base)).not.toBe(reviewVersion('item-1', base));
  });

  it('ignores a hash of a field that is not shown', () => {
    const base = buildProfileVerification();
    const extra = buildProfileVerification({
      current: { ...base.current, hobby: { hash: 'h-hobby', required: false } },
    });
    expect(reviewVersion('item-1', extra)).toBe(reviewVersion('item-1', base));
  });
});
