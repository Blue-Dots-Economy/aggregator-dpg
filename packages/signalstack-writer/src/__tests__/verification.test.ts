import { describe, it, expect, vi } from 'vitest';
import { HttpSignalStackWriter } from '../http.js';
import { buildProfileVerification, SignalStackWriterFake } from '../testing.js';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function writerWith(fetchImpl: typeof fetch): HttpSignalStackWriter {
  return new HttpSignalStackWriter({
    baseUrl: 'http://signals.test',
    apiKey: 'k',
    fetchImpl,
    maxRetries: 0,
  });
}

const ATTACHED = {
  record_id: 'urn:uuid:1',
  item_id: 'item-1',
  status: 'verified',
  verified_at: '2026-12-04T15:00:00Z',
  verified_by: 'org-sig-1',
  superseded_record_id: null,
  signed: true,
  verified_fields: ['name', 'phone'],
  version: 3,
};

const attachInput = {
  actingOrgId: 'org-sig-1',
  coordinatorId: 'coordinator-1',
  itemId: 'item-1',
  source: 'individual' as const,
  uploadId: null,
  signedRecord: { id: 'urn:uuid:1', proof: {} },
};

describe('HttpSignalStackWriter verification', () => {
  it('sends verification: true on decrypt and parses the verification block', async () => {
    const verification = buildProfileVerification();
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        data: [
          {
            item_id: 'item-1',
            item_network: 'blue_dot',
            item_domain: 'seeker',
            item_type: 'profile_1.0',
            item_state: {},
            verification,
            verification_status: 'pending',
            verified_fields: [],
            signed_at: null,
            created_at: 'x',
            updated_at: 'x',
          },
        ],
      }),
    );
    const result = await writerWith(fetchImpl).fetchDecryptedProfiles({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      itemIds: ['item-1'],
      fields: [],
      verification: true,
    });
    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.profiles[0]?.verification).toEqual(verification);
    const url = new URL(String(fetchImpl.mock.calls[0]?.[0]));
    expect(url.pathname).toBe('/api/v1/items');
    expect(url.searchParams.get('item_id')).toBe('item-1');
    expect(url.searchParams.get('reveal')).toBe('private_state');
    expect(url.searchParams.get('include')).toBe('verification');
  });

  it('rejects a verification block with an unknown status', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        data: [
          {
            item_id: 'item-1',
            item_network: 'blue_dot',
            item_domain: 'seeker',
            item_type: 'profile_1.0',
            item_state: {},
            verification: { ...buildProfileVerification(), status: 'maybe' },
            verification_status: 'pending',
            verified_fields: [],
            signed_at: null,
            created_at: 'x',
            updated_at: 'x',
          },
        ],
      }),
    );
    const result = await writerWith(fetchImpl).fetchDecryptedProfiles({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      itemIds: ['item-1'],
      verification: true,
    });
    expect(result.success).toBe(false);
  });

  it('sends the verification tab on the dashboard read', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        by_domain: {},
        metadata: { last_computed_at: null, ttl_seconds: 60, refreshed: true },
      }),
    );
    await writerWith(fetchImpl).fetchDashboard({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      verification: 'needs_review',
    });
    expect(String(fetchImpl.mock.calls[0]?.[0])).toContain('verification=needs_review');
  });

  it('sends the joining filters on the dashboard read', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(200, {
        by_domain: {},
        metadata: { last_computed_at: null, ttl_seconds: 60, refreshed: true },
      }),
    );
    await writerWith(fetchImpl).fetchDashboard({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      joinedOnFrom: '2026-12-01',
      joinedOnTo: '2026-12-24',
    });
    const params = new URL(String(fetchImpl.mock.calls[0]?.[0])).searchParams;
    expect(params.get('joined_on_from')).toBe('2026-12-01');
    expect(params.get('joined_on_to')).toBe('2026-12-24');
    expect(params.has('onboarded_via')).toBe(false);
  });

  it('puts ticks and removed ticks without a record, with the retry key', async () => {
    const pending = { ...ATTACHED, status: 'pending', signed: false };
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(201, pending));
    const result = await writerWith(fetchImpl).attachVerification({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      itemId: 'item-1',
      source: 'individual',
      uploadId: null,
      verify: { name: 'h-name' },
      revoke: ['email'],
      idempotencyKey: 'derived-key',
    });
    expect(result).toEqual({ success: true, value: pending });
    const init = fetchImpl.mock.calls[0]?.[1];
    expect(new Headers(init?.headers).get('idempotency-key')).toBe('derived-key');
    expect(init?.method).toBe('PUT');
    expect(JSON.parse(String(init?.body))).toEqual({
      source: 'individual',
      upload_id: null,
      verify: { name: 'h-name' },
      revoke: ['email'],
    });
  });

  it('puts the signed record on the item with the acting org', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => jsonResponse(201, ATTACHED));
    const result = await writerWith(fetchImpl).attachVerification(attachInput);
    expect(result).toEqual({ success: true, value: ATTACHED });
    const [url, init] = fetchImpl.mock.calls[0] ?? [];
    expect(String(url)).toBe('http://signals.test/api/v1/items/item-1/verification');
    expect(init?.method).toBe('PUT');
    expect(new Headers(init?.headers).get('x-acting-org-id')).toBe('org-sig-1');
    expect(JSON.parse(String(init?.body))).toEqual({
      source: 'individual',
      upload_id: null,
      signed_record: { id: 'urn:uuid:1', proof: {} },
    });
  });

  it('returns the Signals code and changed fields on DETAILS_CHANGED', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(409, {
        type: 'https://example.test/problems/details_changed',
        title: 'Conflict',
        status: 409,
        detail: 'the profile changed after it was signed',
        code: 'details_changed',
        request_id: 'req-1',
        error: 'DETAILS_CHANGED',
        message: 'the profile changed after it was signed',
        errors: [
          { code: 'field_changed', pointer: '/item_state/phone' },
          { code: 'other', pointer: '/source' },
        ],
      }),
    );
    const result = await writerWith(fetchImpl).attachVerification(attachInput);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_CONFLICT');
    expect(result.error.details).toMatchObject({
      upstreamCode: 'DETAILS_CHANGED',
      changedFields: ['phone'],
    });
  });

  it('reads no refusal code from a 500 with the default server error body', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(500, {
        statusCode: 500,
        error: 'Internal Server Error',
        message: 'Internal Server Error',
      }),
    );
    const result = await writerWith(fetchImpl).attachVerification(attachInput);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_SERVER_ERROR');
    expect(result.error.details).not.toHaveProperty('upstreamCode');
  });

  it('reads no refusal code from a 400 with the default validation body', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () =>
      jsonResponse(400, {
        statusCode: 400,
        code: 'FST_ERR_VALIDATION',
        error: 'Bad Request',
        message: 'body/item_id must be string',
      }),
    );
    const result = await writerWith(fetchImpl).attachVerification(attachInput);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_REQUEST');
    expect(result.error.details).not.toHaveProperty('upstreamCode');
  });

  it('refuses an attach without an acting org', async () => {
    const fetchImpl = vi.fn<typeof fetch>();
    const result = await writerWith(fetchImpl).attachVerification({
      ...attachInput,
      actingOrgId: '',
      coordinatorId: 'coordinator-1',
    });
    expect(result.success).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('maps a transport failure to an UpstreamError', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => {
      throw new TypeError('fetch failed');
    });
    const result = await writerWith(fetchImpl).attachVerification(attachInput);
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });

  it('makes one attach call even when the writer retries other calls', async () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response('{}', { status: 503 }));
    const writer = new HttpSignalStackWriter({
      baseUrl: 'http://signals.test',
      apiKey: 'k',
      fetchImpl,
      maxRetries: 2,
      retryBaseMs: 1,
    });
    const result = await writer.attachVerification(attachInput);
    expect(result.success).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

describe('SignalStackWriterFake verification', () => {
  const profile = {
    item_id: 'item-1',
    created_by: 'u',
    item_network: 'blue_dot',
    item_domain: 'seeker',
    item_type: 'profile_1.0',
    acting_org_id: 'org-sig-1',
  };

  it('keeps a part-way save Pending and reports the ticked fields', async () => {
    const fake = new SignalStackWriterFake();
    fake.seed({
      profiles: [profile],
      verifications: [{ item_id: 'item-1', verification: buildProfileVerification() }],
    });
    const attached = await fake.attachVerification({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      itemId: 'item-1',
      source: 'individual',
      uploadId: null,
      verify: { name: 'h-name' },
      revoke: [],
    });
    expect(attached).toMatchObject({
      success: true,
      value: { status: 'pending', signed: false, verified_fields: ['name'] },
    });
  });

  it('returns the seeded block on decrypt and marks the profile verified on attach', async () => {
    const fake = new SignalStackWriterFake();
    fake.seed({
      profiles: [profile],
      verifications: [{ item_id: 'item-1', verification: buildProfileVerification() }],
    });
    const attached = await fake.attachVerification(attachInput);
    expect(attached.success).toBe(true);
    const read = await fake.fetchDecryptedProfiles({
      actingOrgId: 'org-sig-1',
      coordinatorId: 'coordinator-1',
      itemIds: ['item-1'],
      verification: true,
    });
    expect(read.success && read.value.profiles[0]?.verification?.status).toBe('verified');
    expect(read.success && read.value.profiles[0]).toMatchObject({
      verification_status: 'verified',
      verified_fields: ['name', 'phone'],
      signed_at: '2026-01-01T00:00:00.000Z',
    });
    expect(fake.attached).toHaveLength(1);
  });

  it('refuses an attach for a profile another org onboarded', async () => {
    const fake = new SignalStackWriterFake();
    fake.seed({ profiles: [profile] });
    const result = await fake.attachVerification({
      ...attachInput,
      actingOrgId: 'org-other',
      coordinatorId: 'coordinator-1',
    });
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.details).toMatchObject({ upstreamCode: 'ITEM_NOT_FOUND_OR_FORBIDDEN' });
  });
});
