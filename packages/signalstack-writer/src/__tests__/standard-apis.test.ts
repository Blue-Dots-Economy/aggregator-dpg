/**
 * Unit tests for HttpSignalStackWriter on Signals' standard account and item
 * APIs: onboard, probeUser and fetchDecryptedProfiles.
 *
 * @module @aggregator-dpg/signalstack-writer
 */

import { describe, it, expect, vi } from 'vitest';
import { HttpSignalStackWriter } from '../http.js';
import { StaticBearerTokenProvider } from '../static-token-provider.js';
import { buildOnboardInput } from '../testing.js';

const BASE = 'http://signals.test';
const ACCOUNT_ID = '11111111-1111-4111-8111-111111111111';
const ITEM_ID = '22222222-2222-4222-8222-222222222222';

/** A JSON reply with the given status and optional headers. */
function json(status: number, body: unknown, headers: Record<string, string> = {}): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json', ...headers },
  });
}

/** A problem+json reply. */
function problem(status: number, error: string, extra: Record<string, unknown> = {}): Response {
  return new Response(
    JSON.stringify({
      type: `https://example.test/problems/${error.toLowerCase()}`,
      title: 'Error',
      status,
      detail: `${error} detail`,
      code: error.toLowerCase(),
      request_id: 'req-1',
      error,
      message: `${error} detail`,
      ...extra,
    }),
    { status, headers: { 'content-type': 'application/problem+json' } },
  );
}

function account(heldItems: unknown[] = [], created = true): Record<string, unknown> {
  return {
    account_id: ACCOUNT_ID,
    terms_accepted: true,
    contact_verified: false,
    held_items: heldItems,
    created,
  };
}

function item(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    item_id: ITEM_ID,
    item_network: 'blue_dot',
    item_domain: 'seeker',
    item_type: 'profile_1.0',
    item_state: { name: 'Asha' },
    lifecycle_status: 'draft',
    verification_status: 'pending',
    verified_fields: [],
    created_at: '2026-12-01T00:00:00.000Z',
    updated_at: '2026-12-02T00:00:00.000Z',
    ...overrides,
  };
}

function writerWith(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>): HttpSignalStackWriter {
  return new HttpSignalStackWriter({
    baseUrl: BASE,
    apiKey: 'k',
    fetchImpl: fetchMock,
    maxRetries: 0,
  });
}

/** The method, url, headers and parsed body of the n-th fetch call. */
function call(fetchMock: ReturnType<typeof vi.fn<typeof fetch>>, n: number) {
  const [url, init = {}] = fetchMock.mock.calls[n] ?? [''];
  const headers = (init.headers ?? {}) as Record<string, string>;
  const body: unknown = typeof init.body === 'string' ? JSON.parse(init.body) : undefined;
  return { url: String(url), method: init.method, headers, body };
}

const ADULT_CONSENT = {
  compliance: [
    { key: 'user_terms', value: true },
    { key: 'user_privacy', value: true },
    { key: 'profile_creation', value: true },
  ],
  consentVersions: { terms: 3, privacy: 2, profile_creation: 1 },
};

describe('HttpSignalStackWriter.onboard (standard APIs)', () => {
  it('creates the account, then the profile, with idempotency keys and consents', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(json(201, item()));
    const res = await writerWith(fetchMock).onboard(
      buildOnboardInput({
        actingOrgId: 'org-9',
        coordinatorId: 'coordinator-1',
        requestId: 'req-7',
        phoneNumber: '+919876543210',
        email: 'asha@example.com',
        age: 30,
        profile: { name: 'Asha' },
        item_locations: [{ lat: 12.9, lng: 77.6 }],
        idempotencyKey: 'link-sub-1',
        ...ADULT_CONSENT,
        consentVersions: { ...ADULT_CONSENT.consentVersions, brand: 'alimco' },
      }),
    );

    expect(res).toEqual({
      success: true,
      value: {
        user_id: ACCOUNT_ID,
        profile_item_id: ITEM_ID,
        onboarded_at: '2026-12-02T00:00:00.000Z',
        lifecycle_status: 'draft',
      },
    });
    const a = call(fetchMock, 0);
    expect(a.method).toBe('POST');
    expect(a.url).toBe(`${BASE}/api/v1/accounts`);
    expect(a.headers).toMatchObject({
      'x-api-key': 'k',
      'x-acting-org-id': 'org-9',
      'x-acting-coordinator-id': 'coordinator-1',
      'x-request-id': 'req-7',
      'idempotency-key': 'link-sub-1',
    });
    expect(a.body).toEqual({
      name: 'Default User',
      channel: 'link',
      source_id: 'link-1',
      network: 'blue_dot',
      domain: 'seeker',
      phone_number: '+919876543210',
      email: 'asha@example.com',
      age: 30,
      consents: [
        { type: 'platform_terms', version: 3 },
        { type: 'privacy', version: 2 },
      ],
    });
    const i = call(fetchMock, 1);
    expect(i.method).toBe('POST');
    expect(i.url).toBe(`${BASE}/api/v1/items`);
    expect(i.headers).toMatchObject({
      'idempotency-key': 'link-sub-1',
      'x-acting-org-id': 'org-9',
      'x-acting-coordinator-id': 'coordinator-1',
    });
    expect(i.body).toEqual({
      item_network: 'blue_dot',
      item_domain: 'seeker',
      item_type: 'profile_1.0',
      item_state: { name: 'Asha' },
      item_locations: [{ lat: 12.9, lng: 77.6 }],
      account_id: ACCOUNT_ID,
      source_id: 'link-1',
      channel: 'link',
      consent: { category: 'profile_creation', version: 1, brand: 'alimco' },
    });
  });

  it('sends no consents and no brand when none were accepted', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(json(201, item({ lifecycle_status: 'retired' })));
    const res = await writerWith(fetchMock).onboard(buildOnboardInput());
    expect(res.success && res.value.lifecycle_status).toBe(undefined);
    expect(call(fetchMock, 0).body).not.toHaveProperty('consents');
    expect(call(fetchMock, 1).body).not.toHaveProperty('consent');
    expect(call(fetchMock, 1).body).not.toHaveProperty('item_locations');
  });

  it('account_only calls only POST /accounts and drops profile_creation', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, account([], false)));
    const res = await writerWith(fetchMock).onboard(
      buildOnboardInput({
        submit_mode: 'account_only',
        compliance: ADULT_CONSENT.compliance,
        consentVersions: { terms: 3, privacy: 2 },
      }),
    );
    expect(res).toEqual({
      success: true,
      value: { user_id: ACCOUNT_ID, profile_item_id: '', onboarded_at: '' },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('a link submission for a held profile returns already_registered without writing', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(
        200,
        account(
          [
            {
              item_id: 'other',
              item_network: 'blue_dot',
              item_domain: 'provider',
              item_type: 'job_1.0',
              lifecycle_status: 'live',
              verification_status: 'pending',
            },
            {
              item_id: ITEM_ID,
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              lifecycle_status: 'live',
              verification_status: 'pending',
            },
          ],
          false,
        ),
      ),
    );
    const res = await writerWith(fetchMock).onboard(buildOnboardInput());
    expect(res).toEqual({
      success: true,
      value: {
        user_id: ACCOUNT_ID,
        profile_item_id: ITEM_ID,
        onboarded_at: '',
        already_registered: true,
        lifecycle_status: 'live',
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('maps a 409 profile_exists on POST /items to already_registered for a link submission', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(
        problem(409, 'PROFILE_EXISTS', { errors: [{ code: 'profile_exists', item_id: ITEM_ID }] }),
      );
    const res = await writerWith(fetchMock).onboard(buildOnboardInput());
    expect(res).toEqual({
      success: true,
      value: {
        user_id: ACCOUNT_ID,
        profile_item_id: ITEM_ID,
        onboarded_at: '',
        already_registered: true,
      },
    });
  });

  it('a bulk row for a held profile reads the ETag and PATCHes with If-Match', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json(
          200,
          account(
            [
              {
                item_id: 'retired-one',
                item_network: 'blue_dot',
                item_domain: 'seeker',
                item_type: 'profile_1.0',
                lifecycle_status: 'retired',
                verification_status: 'pending',
              },
              {
                item_id: ITEM_ID,
                item_network: 'blue_dot',
                item_domain: 'seeker',
                item_type: 'profile_1.0',
                lifecycle_status: 'draft',
                verification_status: 'pending',
              },
            ],
            false,
          ),
        ),
      )
      .mockResolvedValueOnce(json(200, item(), { etag: '"7"' }))
      .mockResolvedValueOnce(json(200, item({ lifecycle_status: 'live' })));
    const res = await writerWith(fetchMock).onboard(
      buildOnboardInput({
        channel: 'bulk',
        source_id: 'upload-1',
        idempotencyKey: 'upload-1:4',
        profile: { name: 'Asha', skills: 'x' },
        item_locations: [{ lat: 1, lng: 2 }],
      }),
    );
    expect(res).toEqual({
      success: true,
      value: {
        user_id: ACCOUNT_ID,
        profile_item_id: ITEM_ID,
        onboarded_at: '2026-12-02T00:00:00.000Z',
        lifecycle_status: 'live',
      },
    });
    const get = call(fetchMock, 1);
    expect(get.method).toBe('GET');
    expect(get.url).toBe(`${BASE}/api/v1/items/${ITEM_ID}`);
    const patch = call(fetchMock, 2);
    expect(patch.method).toBe('PATCH');
    expect(patch.url).toBe(`${BASE}/api/v1/items/${ITEM_ID}`);
    expect(patch.headers).toMatchObject({
      'if-match': '"7"',
      'content-type': 'application/merge-patch+json',
    });
    expect(patch.body).toEqual({
      item_state: { name: 'Asha', skills: 'x' },
      item_locations: [{ lat: 1, lng: 2 }],
    });
  });

  it('a bulk row that races into 409 profile_exists updates the held profile', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(
        json(409, { error: 'PROFILE_EXISTS', message: 'held', item_id: ITEM_ID }),
      )
      .mockResolvedValueOnce(json(200, item(), { etag: '"2"' }))
      .mockResolvedValueOnce(json(200, item()));
    const res = await writerWith(fetchMock).onboard(buildOnboardInput({ channel: 'bulk' }));
    expect(res.success && res.value.profile_item_id).toBe(ITEM_ID);
    expect(call(fetchMock, 3).method).toBe('PATCH');
  });

  it('fails when the profile read has no ETag', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(
        json(
          200,
          account([
            {
              item_id: ITEM_ID,
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              lifecycle_status: 'draft',
              verification_status: 'pending',
            },
          ]),
        ),
      )
      .mockResolvedValueOnce(json(200, item()));
    const res = await writerWith(fetchMock).onboard(buildOnboardInput({ channel: 'bulk' }));
    expect(!res.success && res.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('maps a failed profile read and a 412 PATCH', async () => {
    const held = account([
      {
        item_id: ITEM_ID,
        item_network: 'blue_dot',
        item_domain: 'seeker',
        item_type: 'profile_1.0',
        lifecycle_status: 'draft',
        verification_status: 'pending',
      },
    ]);
    const readFail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(200, held))
      .mockResolvedValueOnce(problem(404, 'ITEM_NOT_FOUND'));
    const r1 = await writerWith(readFail).onboard(buildOnboardInput({ channel: 'bulk' }));
    expect(!r1.success && r1.error.code).toBe('SIGNALSTACK_NOT_FOUND');

    const patchFail = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(200, held))
      .mockResolvedValueOnce(json(200, item(), { etag: '"3"' }))
      .mockResolvedValueOnce(problem(412, 'VERSION_MISMATCH'));
    const r2 = await writerWith(patchFail).onboard(buildOnboardInput({ channel: 'bulk' }));
    expect(!r2.success && r2.error.code).toBe('SIGNALSTACK_PRECONDITION_FAILED');
  });

  it('refuses before calling Signals when a consent version is missing', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const res = await writerWith(fetchMock).onboard(
      buildOnboardInput({ compliance: ADULT_CONSENT.compliance, consentVersions: { terms: 3 } }),
    );
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.code).toBe('SIGNALSTACK_CONSENT_VERSION_MISSING');
      expect(res.error.details).toEqual({ missing: ['user_privacy', 'profile_creation'] });
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('refuses a declined point, a lone terms point and an unknown point', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const w = writerWith(fetchMock);
    const declined = await w.onboard(
      buildOnboardInput({ compliance: [{ key: 'user_terms', value: false }] }),
    );
    expect(!declined.success && declined.error.code).toBe('SIGNALSTACK_CONSENT_DECLINED');
    const lone = await w.onboard(
      buildOnboardInput({
        compliance: [{ key: 'user_terms', value: true }],
        consentVersions: { terms: 1, privacy: 1 },
      }),
    );
    expect(!lone.success && lone.error.code).toBe('SIGNALSTACK_INPUT_INVALID');
    const unknown = await w.onboard(buildOnboardInput({ compliance: [{ key: 'x', value: true }] }));
    expect(!unknown.success && unknown.error.code).toBe('SIGNALSTACK_INPUT_INVALID');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    [422, 'CONSENT_VERSION_MISMATCH', {}],
    [409, 'CONSENT_VERSION_STALE', { current_version: 4 }],
  ])(
    'maps a stale consent version (%s %s) to SIGNALSTACK_CONSENT_VERSION_STALE',
    async (status, code, extra) => {
      const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(problem(status, code, extra));
      const res = await writerWith(fetchMock).onboard(buildOnboardInput({ ...ADULT_CONSENT }));
      expect(res.success).toBe(false);
      if (!res.success) {
        expect(res.error.code).toBe('SIGNALSTACK_CONSENT_VERSION_STALE');
        expect(res.error.details).toMatchObject({ status, upstreamCode: code });
      }
    },
  );

  it('reads the problem code and per-field errors from a 422 item create', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(
        problem(422, 'INVALID_ITEM_STATE', {
          errors: [
            { code: 'invalid', pointer: '/item_state/skills', detail: 'Skills is too long' },
            { code: 'invalid' },
          ],
        }),
      );
    const res = await writerWith(fetchMock).onboard(buildOnboardInput());
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.code).toBe('SIGNALSTACK_BAD_REQUEST');
      expect(res.error.details).toEqual({
        status: 422,
        signalsMessage: 'INVALID_ITEM_STATE detail',
        upstreamCode: 'INVALID_ITEM_STATE',
        signalsFields: { skills: 'Skills is too long' },
      });
    }
  });

  it('keeps the specific codes for the profile cap and an out-of-country point', async () => {
    const cap = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(problem(422, 'PROFILE_LIMIT_REACHED'));
    const r1 = await writerWith(cap).onboard(buildOnboardInput());
    expect(!r1.success && r1.error.code).toBe('SIGNALSTACK_PROFILE_LIMIT_REACHED');
    const geo = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(json(400, { error: 'LOCATION_OUTSIDE_COUNTRY', message: 'out' }));
    const r2 = await writerWith(geo).onboard(buildOnboardInput());
    expect(!r2.success && r2.error.code).toBe('SIGNALSTACK_LOCATION_OUTSIDE_COUNTRY');
  });

  it('maps a refused account create and a malformed account reply', async () => {
    const refused = vi.fn<typeof fetch>().mockResolvedValueOnce(problem(403, 'FORBIDDEN'));
    const r1 = await writerWith(refused).onboard(buildOnboardInput());
    expect(!r1.success && r1.error.code).toBe('SIGNALSTACK_FORBIDDEN');
    const bad = vi.fn<typeof fetch>().mockResolvedValueOnce(json(201, { nope: true }));
    const r2 = await writerWith(bad).onboard(buildOnboardInput());
    expect(!r2.success && r2.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    const badItem = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(json(201, { lifecycle_status: 'draft' }));
    const r3 = await writerWith(badItem).onboard(buildOnboardInput());
    expect(!r3.success && r3.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('maps a transport failure', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('fetch failed'));
    const res = await writerWith(fetchMock).onboard(buildOnboardInput());
    expect(!res.success && res.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });

  it('retries a 503 account create with the same idempotency key', async () => {
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(problem(503, 'UNAVAILABLE'))
      .mockResolvedValueOnce(json(201, account()))
      .mockResolvedValueOnce(json(201, item()));
    const w = new HttpSignalStackWriter({
      baseUrl: BASE,
      apiKey: 'k',
      fetchImpl: fetchMock,
      retryBaseMs: 0,
    });
    const res = await w.onboard(buildOnboardInput({ idempotencyKey: 'k-1' }));
    expect(res.success).toBe(true);
    expect(call(fetchMock, 0).headers['idempotency-key']).toBe('k-1');
    expect(call(fetchMock, 1).headers['idempotency-key']).toBe('k-1');
  });
});

describe('HttpSignalStackWriter.probeUser (accounts/search)', () => {
  const probe = {
    actingOrgId: 'org-9',
    coordinatorId: 'coordinator-1',
    network: 'blue_dot',
    domain: 'seeker',
  };

  it('posts the phone number (not the email) with network and domain', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [] }));
    const res = await writerWith(fetchMock).probeUser({
      ...probe,
      phoneNumber: '+919876543210',
      email: 'a@example.com',
      requestId: 'r',
    });
    expect(res).toEqual({ success: true, value: { user_exists: false, lifecycle_summary: null } });
    const c = call(fetchMock, 0);
    expect(c.method).toBe('POST');
    expect(c.url).toBe(`${BASE}/api/v1/accounts/search`);
    expect(c.headers).toMatchObject({ 'x-acting-org-id': 'org-9', 'x-request-id': 'r' });
    expect(c.body).toEqual({
      phone_number: '+919876543210',
      network: 'blue_dot',
      domain: 'seeker',
    });
  });

  it('posts the email when there is no phone number', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [] }));
    await writerWith(fetchMock).probeUser({ ...probe, email: 'a@example.com' });
    expect(call(fetchMock, 0).body).toEqual({
      email: 'a@example.com',
      network: 'blue_dot',
      domain: 'seeker',
    });
  });

  it('reads the held profile for the probed domain', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(200, {
        data: [
          account([
            {
              item_id: 'p',
              item_network: 'blue_dot',
              item_domain: 'provider',
              item_type: 'job_1.0',
              lifecycle_status: 'live',
              verification_status: 'pending',
            },
            {
              item_id: ITEM_ID,
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              lifecycle_status: 'paused',
              verification_status: 'pending',
            },
          ]),
        ],
      }),
    );
    const res = await writerWith(fetchMock).probeUser({ ...probe, phoneNumber: '+919876543210' });
    expect(res).toEqual({
      success: true,
      value: {
        user_exists: true,
        lifecycle_summary: { primary_item: { item_id: ITEM_ID, lifecycle_status: 'paused' } },
      },
    });
  });

  it('an existing account with no profile here, or a retired one, has no summary', async () => {
    const none = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [account()] }));
    expect(await writerWith(none).probeUser({ ...probe, phoneNumber: '+91' })).toEqual({
      success: true,
      value: { user_exists: true, lifecycle_summary: null },
    });
    const retired = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(200, {
        data: [
          account([
            {
              item_id: ITEM_ID,
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              lifecycle_status: 'retired',
              verification_status: 'pending',
            },
          ]),
        ],
      }),
    );
    expect(await writerWith(retired).probeUser({ ...probe, phoneNumber: '+91' })).toEqual({
      success: true,
      value: { user_exists: true, lifecycle_summary: null },
    });
  });

  it('fails on an unknown lifecycle status or a malformed reply', async () => {
    const odd = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(200, {
        data: [
          account([
            {
              item_id: ITEM_ID,
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              lifecycle_status: 'weird',
              verification_status: 'pending',
            },
          ]),
        ],
      }),
    );
    const r1 = await writerWith(odd).probeUser({ ...probe, phoneNumber: '+91' });
    expect(!r1.success && r1.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    const bad = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { accounts: [] }));
    const r2 = await writerWith(bad).probeUser({ ...probe, phoneNumber: '+91' });
    expect(!r2.success && r2.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it.each([
    [422, 'ValidationError', 'SIGNALSTACK_BAD_REQUEST'],
    [400, 'ValidationError', 'SIGNALSTACK_BAD_REQUEST'],
    [403, 'AuthError', 'SIGNALSTACK_FORBIDDEN'],
    [500, 'UpstreamError', 'SIGNALSTACK_SERVER_ERROR'],
  ])('maps a %s reply to %s', async (status, name, code) => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(problem(status, 'X'));
    const res = await writerWith(fetchMock).probeUser({ ...probe, phoneNumber: '+91' });
    expect(res.success).toBe(false);
    if (!res.success) {
      expect(res.error.name).toBe(name);
      expect(res.error.code).toBe(code);
    }
  });

  it('refuses missing input without calling Signals', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const w = writerWith(fetchMock);
    expect(
      (await w.probeUser({ ...probe, actingOrgId: '', coordinatorId: 'coordinator-1' })).success,
    ).toBe(false);
    expect((await w.probeUser({ ...probe })).success).toBe(false);
    expect((await w.probeUser({ ...probe, domain: '', email: 'a@b.c' })).success).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('maps a transport failure', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('down'));
    const res = await writerWith(fetchMock).probeUser({ ...probe, phoneNumber: '+91' });
    expect(!res.success && res.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });
});

describe('HttpSignalStackWriter.fetchDecryptedProfiles (GET /items)', () => {
  const VERIFICATION = {
    status: 'pending',
    required: ['name'],
    optional: ['skills'],
    missing_required: [],
    changed_fields: [],
    fields_to_check_again: [],
    verified_fields: [],
    verified_by: null,
    verified_at: null,
    to_sign: { attributes: { name: { hash: 'h', required: true } } },
    fields: {
      name: { state: 'not_checked', required: true },
      skills: { state: 'not_checked', required: false },
    },
    current: { name: { hash: 'h', required: true }, skills: { hash: 'h2', required: false } },
    needs_review: true,
  };

  it('reads 100 ids per request and lists ids Signals did not return as skipped', async () => {
    const ids = Array.from({ length: 150 }, (_, n) => `id-${n}`);
    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(200, { data: [item({ item_id: 'id-0' })], next_cursor: null }))
      .mockResolvedValueOnce(
        json(200, {
          data: [item({ item_id: 'id-149' }), item({ item_id: 'id-120', reveal_failed: true })],
        }),
      );
    const res = await writerWith(fetchMock).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [...ids, 'id-0'],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    const first = new URL(call(fetchMock, 0).url);
    expect(first.pathname).toBe('/api/v1/items');
    expect(first.searchParams.get('item_id')?.split(',')).toHaveLength(100);
    expect(first.searchParams.get('limit')).toBe('100');
    expect(first.searchParams.get('reveal')).toBe('private_state');
    expect(first.searchParams.get('include')).toBe('verification');
    expect(call(fetchMock, 0).headers['x-acting-org-id']).toBe('org-9');
    expect(new URL(call(fetchMock, 1).url).searchParams.get('item_id')?.split(',')).toHaveLength(
      50,
    );
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.value.profiles.map((p) => p.item_id)).toEqual(['id-0', 'id-149']);
      expect(res.value.skipped).toHaveLength(148);
      expect(res.value.skipped).toContain('id-120');
      expect(res.value.profiles[0]).toEqual({
        item_id: 'id-0',
        item_network: 'blue_dot',
        item_domain: 'seeker',
        item_type: 'profile_1.0',
        item_state: { name: 'Asha' },
        verification_status: 'pending',
        verified_fields: [],
        signed_at: null,
        created_at: '2026-12-01T00:00:00.000Z',
        updated_at: '2026-12-02T00:00:00.000Z',
      });
    }
  });

  it('takes signed_at from a Verified block and refuses a short block when verification was asked for', async () => {
    const verifiedRow = item({
      verification_status: 'verified',
      verified_fields: ['name'],
      verification: {
        status: 'verified',
        verified_by: 'org-9',
        verified_at: '2026-12-03T00:00:00Z',
      },
    });
    const plain = await writerWith(
      vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [verifiedRow] })),
    ).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [ITEM_ID],
    });
    expect(plain.success && plain.value.profiles[0]).toMatchObject({
      verification_status: 'verified',
      verified_fields: ['name'],
      signed_at: '2026-12-03T00:00:00Z',
    });
    expect(plain.success && plain.value.profiles[0]?.verification).toBeUndefined();

    const short = await writerWith(
      vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [verifiedRow] })),
    ).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [ITEM_ID],
      verification: true,
    });
    expect(!short.success && short.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('asks for contact and verification, and keeps only the verification fields', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValueOnce(
      json(200, {
        data: [
          item({
            item_state: { name: 'Asha', skills: 'x', secret: 'y' },
            contact: {
              name: { value: 'Asha', source: 'item' },
              email: { value: null, source: null },
              phone: { value: '+91', source: 'user' },
            },
            verification: VERIFICATION,
          }),
        ],
      }),
    );
    const res = await writerWith(fetchMock).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [ITEM_ID],
      contact: ['phone'],
      verification: true,
    });
    const params = new URL(call(fetchMock, 0).url).searchParams;
    expect(params.get('reveal')).toBe('private_state,contact');
    expect(params.get('include')).toBe('verification');
    expect(res.success).toBe(true);
    if (res.success) {
      const row = res.value.profiles[0];
      expect(row?.item_state).toEqual({ name: 'Asha', skills: 'x' });
      expect(row?.contact).toEqual({ phone: { value: '+91', source: 'user' } });
      expect(row?.verification).toMatchObject({ status: 'pending', required: ['name'] });
    }
  });

  it('fields [] reveals nothing private and returns an empty item_state', async () => {
    const noVerify = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { data: [item()] }));
    await writerWith(noVerify).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [ITEM_ID],
      fields: [],
      contact: true,
    });
    expect(new URL(call(noVerify, 0).url).searchParams.get('reveal')).toBe('contact');

    const fetchMock = vi
      .fn<typeof fetch>()
      .mockResolvedValueOnce(json(200, { data: [item({ verification: VERIFICATION })] }));
    const res = await writerWith(fetchMock).fetchDecryptedProfiles({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      itemIds: [ITEM_ID],
      fields: [],
      verification: true,
    });
    expect(new URL(call(fetchMock, 0).url).searchParams.get('reveal')).toBe('private_state');
    expect(res.success && res.value.profiles[0]?.item_state).toEqual({});
    expect(res.success && res.value.profiles[0]?.verification).toMatchObject({
      status: 'pending',
      needs_review: true,
    });
  });

  it('maps a refusal, a malformed reply and a transport failure', async () => {
    const refused = vi.fn<typeof fetch>().mockResolvedValueOnce(problem(403, 'MISSING_CAPABILITY'));
    const r1 = await writerWith(refused).fetchDecryptedProfiles({
      actingOrgId: 'o',
      coordinatorId: 'coordinator-1',
      itemIds: ['a'],
    });
    expect(!r1.success && r1.error.code).toBe('SIGNALSTACK_FORBIDDEN');
    const bad = vi.fn<typeof fetch>().mockResolvedValueOnce(json(200, { profiles: [] }));
    const r2 = await writerWith(bad).fetchDecryptedProfiles({
      actingOrgId: 'o',
      coordinatorId: 'coordinator-1',
      itemIds: ['a'],
    });
    expect(!r2.success && r2.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    const down = vi.fn<typeof fetch>().mockRejectedValueOnce(new TypeError('down'));
    const r3 = await writerWith(down).fetchDecryptedProfiles({
      actingOrgId: 'o',
      coordinatorId: 'coordinator-1',
      itemIds: ['a'],
    });
    expect(!r3.success && r3.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });

  it('refuses missing input without calling Signals', async () => {
    const fetchMock = vi.fn<typeof fetch>();
    const w = writerWith(fetchMock);
    expect(
      (
        await w.fetchDecryptedProfiles({
          actingOrgId: '',
          coordinatorId: 'coordinator-1',
          itemIds: ['a'],
        })
      ).success,
    ).toBe(false);
    expect(
      (
        await w.fetchDecryptedProfiles({
          actingOrgId: 'o',
          coordinatorId: 'coordinator-1',
          itemIds: [],
        })
      ).success,
    ).toBe(false);
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('StaticBearerTokenProvider', () => {
  it('sends the forwarded token and does not swap it after a 401', async () => {
    const fetchMock = vi.fn<typeof fetch>().mockResolvedValue(problem(401, 'UNAUTHORIZED'));
    const w = new HttpSignalStackWriter({
      baseUrl: BASE,
      tokenProvider: new StaticBearerTokenProvider(' user-token '),
      fetchImpl: fetchMock,
      maxRetries: 0,
    });
    const res = await w.probeUser({
      actingOrgId: 'org-9',
      coordinatorId: 'coordinator-1',
      phoneNumber: '+91',
      network: 'blue_dot',
      domain: 'seeker',
    });
    expect(!res.success && res.error.code).toBe('SIGNALSTACK_FORBIDDEN');
    for (const n of fetchMock.mock.calls.keys()) {
      expect(call(fetchMock, n).headers.authorization).toBe('Bearer user-token');
    }
  });

  it('refuses an empty token', async () => {
    const provider = new StaticBearerTokenProvider('  ');
    const res = await provider.getToken();
    expect(!res.success && res.error.code).toBe('SIGNALSTACK_TOKEN_MISSING');
    provider.invalidate();
  });
});
