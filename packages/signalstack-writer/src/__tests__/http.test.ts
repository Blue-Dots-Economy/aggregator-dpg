/**
 * Unit tests for HttpSignalStackWriter.
 *
 * Every test stubs the `fetchImpl` constructor parameter so no real network
 * call is made. The stub is a `vi.fn()` typed as `typeof fetch` so TypeScript
 * enforces the shape of the mock response object.
 *
 * @module @aggregator-dpg/signalstack-writer
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { HttpSignalStackWriter } from '../http.js';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/**
 * Builds a minimal successful fetch Response stub that returns the given JSON
 * body. Only the fields the implementation reads are provided.
 */
function okJsonResponse(body: unknown): Response {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/**
 * Builds a non-2xx Response stub with a JSON error body.
 */
function errJsonResponse(status: number, body: unknown): Response {
  return {
    ok: false,
    status,
    headers: new Headers({ 'content-type': 'application/json' }),
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

/**
 * Builds a non-2xx Response stub with a plain-text body.
 */
function errTextResponse(status: number, body: string): Response {
  return {
    ok: false,
    status,
    headers: new Headers({ 'content-type': 'text/plain' }),
    json: async () => {
      throw new SyntaxError('Not JSON');
    },
    text: async () => body,
  } as unknown as Response;
}

/**
 * Canonical new-shape dashboard payload used across multiple tests.
 */
const CANONICAL_DASHBOARD_PAYLOAD = {
  by_domain: {
    seeker: {
      rollup: {
        total_items: 5,
        complete_profiles: 2,
        has_applications: 3,
        by_status: { new: 1, active: 3, at_risk: 0, inactive: 1 },
        by_initiated_action_status: { create: 4, accept: 0, reject: 0, cancel: 0 },
        by_received_action_status: { create: 0, accept: 5, reject: 1, cancel: 0 },
        total_users: 4,
        avg_items_per_user: 1.25,
        avg_actions_per_user: 3.3,
        mode_wise_counts: { link: 5 },
      },
      items: [
        {
          profile_item_id: 'p-abc',
          user_id: 'u-123',
          name: 'Asha',
          item_network: 'purple_dot',
          item_domain: 'seeker',
          item_type: 'profile_1.0',
          onboarded_via: 'link',
          profile_status: 'active',
          profile_completion_pct: 80,
          profile_created_at: '2026-01-01T00:00:00Z',
          profile_last_updated_at: '2026-01-02T00:00:00Z',
          age_days: 5,
          initiated: { create: 1, accept: 0, reject: 0, cancel: 0 },
          received: { create: 0, accept: 1, reject: 0, cancel: 0 },
          last_initiated_at: { create: '2026-01-01T00:00:00Z' },
          last_received_at: { accept: '2026-01-02T00:00:00Z' },
          actionable_tags: [],
        },
      ],
      total_matching: 5,
      next_cursor: null,
    },
  },
  metadata: {
    last_computed_at: '2026-01-01T00:00:00Z',
    ttl_seconds: 3600,
    refreshed: false,
  },
};

/** Minimal valid onboard response from signalstack Plan-C */
const ONBOARD_RESPONSE = {
  user_id: 'user-abc',
  onboarded_at: '2026-01-01T00:00:00Z',
  items: [
    {
      item_id: 'item-xyz',
      item_network: 'blue_dot',
      item_domain: 'seeker',
      item_type: 'profile_1.0',
    },
  ],
};

/** Minimal valid upsert aggregator response */
const UPSERT_AGGREGATOR_RESPONSE = {
  org_id: 'org-123',
  external_id: 'ext-abc',
  name: 'Test Aggregator',
  slug: 'test-aggregator',
};

// ---------------------------------------------------------------------------
// constructor
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter constructor', () => {
  it('throws when baseUrl is missing', () => {
    expect(
      () =>
        new HttpSignalStackWriter({
          baseUrl: '',
          apiKey: 'test-key',
        }),
    ).toThrow('HttpSignalStackWriter requires baseUrl');
  });

  it('throws when apiKey is missing', () => {
    expect(
      () =>
        new HttpSignalStackWriter({
          baseUrl: 'http://signalstack.test',
          apiKey: '',
        }),
    ).toThrow('HttpSignalStackWriter requires either apiKey or tokenProvider');
  });
});

// ---------------------------------------------------------------------------
// onboard()
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter.fetchDashboard — happy path', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      // Single-attempt: these suites assert the one-shot status/transport
      // mapping. Retry/backoff behaviour is covered in its own describe below.
      maxRetries: 0,
    });
  });

  it('returns ok with canonical new-shape payload', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    if (!result.success) return;

    const slice = result.value.by_domain['seeker']!;
    expect(slice).toBeDefined();
    expect(Array.isArray(slice.items)).toBe(true);
    expect(slice.items).toHaveLength(1);

    // Rollup new-shape fields
    expect(slice.rollup.total_items).toBe(5);
    expect(slice.rollup.complete_profiles).toBe(2);
    expect(slice.rollup.has_applications).toBe(3);
    expect(slice.rollup.by_status).toEqual({ new: 1, active: 3, at_risk: 0, inactive: 1 });
    expect(slice.rollup.by_initiated_action_status).toEqual({
      create: 4,
      accept: 0,
      reject: 0,
      cancel: 0,
    });
    expect(slice.rollup.by_received_action_status).toEqual({
      create: 0,
      accept: 5,
      reject: 1,
      cancel: 0,
    });
    expect(slice.rollup.total_users).toBe(4);
    expect(slice.rollup.avg_items_per_user).toBe(1.25);
    expect(slice.rollup.avg_actions_per_user).toBe(3.3);
    expect(slice.rollup.mode_wise_counts).toEqual({ link: 5 });

    // Metadata
    expect(result.value.metadata.last_computed_at).toBe('2026-01-01T00:00:00Z');
    expect(result.value.metadata.ttl_seconds).toBe(3600);
    expect(result.value.metadata.refreshed).toBe(false);
  });

  it('passes x-acting-org-id header to signalstack', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-xyz' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        headers: expect.objectContaining({ 'x-acting-org-id': 'org-xyz' }),
      }),
    );
  });

  it('item row carries directional maps + identity fields', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });
    expect(result.success).toBe(true);
    if (!result.success) return;

    const item = result.value.by_domain['seeker']!.items[0]!;
    expect(item['profile_item_id']).toBe('p-abc');
    expect(item['user_id']).toBe('u-123');
    expect((item['initiated'] as Record<string, number>)['create']).toBe(1);
    expect((item['received'] as Record<string, number>)['accept']).toBe(1);
    expect((item['last_initiated_at'] as Record<string, string>)['create']).toBe(
      '2026-01-01T00:00:00Z',
    );
    expect((item['last_received_at'] as Record<string, string>)['accept']).toBe(
      '2026-01-02T00:00:00Z',
    );
    // Sparse maps omit buckets that never occurred.
    expect((item['last_initiated_at'] as Record<string, string>)['reject']).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// fetchDashboard() — refresh URL forwarding
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter.fetchDashboard — refresh flag', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      // Single-attempt: these suites assert the one-shot status/transport
      // mapping. Retry/backoff behaviour is covered in its own describe below.
      maxRetries: 0,
    });
  });

  it('appends ?refresh=true when query.refresh is true', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc', refresh: true });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('refresh=true'),
      expect.anything(),
    );
  });

  it('forwards a comma-separated ?lifecycle= filter when provided', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc', lifecycle: ['live', 'paused'] });

    const url = String(fetchMock.mock.calls[0]?.[0]);
    expect(url).toContain('lifecycle=live%2Cpaused');
  });

  it('forwards a comma-separated ?status= filter when provided', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc', status: 'new,active' });

    const url = new URL(String(fetchMock.mock.calls[0]?.[0]));
    expect(url.searchParams.get('status')).toBe('new,active');
  });

  it('does NOT append lifecycle when unset or empty', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc', lifecycle: [] });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.not.stringContaining('lifecycle='),
      expect.anything(),
    );
  });

  it('does NOT append refresh when query.refresh is unset', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.not.stringContaining('refresh='),
      expect.anything(),
    );
  });

  it('does NOT append refresh when query.refresh is false', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    await writer.fetchDashboard({ actingOrgId: 'org-abc', refresh: false });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.not.stringContaining('refresh='),
      expect.anything(),
    );
  });
});

// ---------------------------------------------------------------------------
// fetchDashboard() — validation failures (malformed upstream payloads)
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter.fetchDashboard — malformed payload', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      // Single-attempt: these suites assert the one-shot status/transport
      // mapping. Retry/backoff behaviour is covered in its own describe below.
      maxRetries: 0,
    });
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when by_domain is missing', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse({ metadata: {} }));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when metadata is missing', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        by_domain: {
          seeker: {
            rollup: {
              total_items: 0,
              by_initiated_action_status: {},
              by_received_action_status: {},
              by_status: {},
            },
            items: [],
          },
        },
      }),
    );

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when a domain slice lacks items[]', async () => {
    const payload = {
      by_domain: {
        seeker: {
          // items is missing
          rollup: {
            total_items: 0,
            by_initiated_action_status: {},
            by_received_action_status: {},
            by_status: {},
          },
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };

    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('items');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when rollup is missing', async () => {
    const payload = {
      by_domain: {
        seeker: {
          items: [],
          // rollup is missing
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };

    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when rollup is missing by_initiated_action_status', async () => {
    const payload = {
      by_domain: {
        seeker: {
          items: [],
          rollup: {
            total_items: 0,
            // by_initiated_action_status is missing
            by_received_action_status: {},
            by_status: { new: 0 },
          },
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };

    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('by_initiated_action_status');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when rollup is missing total_items', async () => {
    const payload = {
      by_domain: {
        seeker: {
          items: [],
          rollup: {
            // total_items is missing
            by_initiated_action_status: {},
            by_received_action_status: {},
            by_status: {},
          },
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };

    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('total_items');
  });

  it('returns SIGNALSTACK_INPUT_INVALID when actingOrgId is empty', async () => {
    const result = await writer.fetchDashboard({ actingOrgId: '' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_INPUT_INVALID');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when a domain slice is not an object', async () => {
    const payload = {
      by_domain: { seeker: 'not-an-object' },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };
    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('by_domain.seeker (invalid_type)');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when rollup is missing by_received_action_status', async () => {
    const payload = {
      by_domain: {
        seeker: {
          items: [],
          rollup: {
            total_items: 0,
            by_initiated_action_status: {},
            // by_received_action_status is missing
            by_status: {},
          },
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };
    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('by_received_action_status');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when rollup is missing by_status', async () => {
    const payload = {
      by_domain: {
        seeker: {
          items: [],
          rollup: {
            total_items: 0,
            by_initiated_action_status: {},
            by_received_action_status: {},
            // by_status is missing
          },
          total_matching: 0,
          next_cursor: null,
        },
      },
      metadata: { last_computed_at: '2026-01-01T00:00:00Z', ttl_seconds: 3600, refreshed: false },
    };
    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.message).toContain('by_status');
  });

  it('returns a bare status message when the non-ok body carries no upstream message', async () => {
    fetchMock.mockResolvedValueOnce(errTextResponse(500, ''));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toBe('signalstack dashboard returned 500');
  });

  it('maps an aborted (timed-out) request to SIGNALSTACK_TIMEOUT', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    fetchMock.mockRejectedValueOnce(abortError);

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TIMEOUT');
  });

  it('maps 503 to SIGNALSTACK_SERVER_ERROR', async () => {
    fetchMock.mockResolvedValueOnce(errTextResponse(503, 'Service Unavailable'));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_SERVER_ERROR');
  });

  it('returns SIGNALSTACK_TRANSPORT_FAILED on network error', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connection refused'));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });
});

// ---------------------------------------------------------------------------
// exportDashboardCsv()
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter.exportDashboardCsv', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      // Single-attempt: these suites assert the one-shot status/transport
      // mapping. Retry/backoff behaviour is covered in its own describe below.
      maxRetries: 0,
    });
  });

  it('returns ok with csv and filename on success', async () => {
    const csvBody = 'name,status\nAsha,active';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => csvBody,
    } as unknown as Response);

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.csv).toBe(csvBody);
    expect(result.value.filename).toMatch(/^aggregator-dashboard-all-\d{4}-\d{2}-\d{2}\.csv$/);
  });

  it('appends ?refresh=true when refresh is true', async () => {
    const csvBody = 'name,status\nAsha,active';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => csvBody,
    } as unknown as Response);

    await writer.exportDashboardCsv({ actingOrgId: 'org-abc', refresh: true });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining('refresh=true'),
      expect.anything(),
    );
  });

  it('does NOT append refresh when refresh is unset', async () => {
    const csvBody = 'name,status\nAsha,active';
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => csvBody,
    } as unknown as Response);

    await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(fetchMock).toHaveBeenCalledWith(
      expect.not.stringContaining('refresh='),
      expect.anything(),
    );
  });

  it('returns SIGNALSTACK_INPUT_INVALID when actingOrgId is missing', async () => {
    const result = await writer.exportDashboardCsv({ actingOrgId: '' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_INPUT_INVALID');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when csv body is empty', async () => {
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      text: async () => '',
    } as unknown as Response);

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('maps a non-2xx response to UpstreamError', async () => {
    fetchMock.mockResolvedValueOnce(errJsonResponse(503, { error: 'DOWN', message: 'try later' }));

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_SERVER_ERROR');
    expect(result.error.message).toContain('try later');
  });

  it('falls back to a bare status message when the error body has no upstream message', async () => {
    fetchMock.mockResolvedValueOnce(errTextResponse(500, ''));

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toBe('signalstack dashboard export returned 500');
  });

  it('returns SIGNALSTACK_TRANSPORT_FAILED when fetch throws', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });

  it('maps an aborted (timed-out) request to SIGNALSTACK_TIMEOUT', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    fetchMock.mockRejectedValueOnce(abortError);

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TIMEOUT');
  });
});

// ---------------------------------------------------------------------------
// upsertAggregator()
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter.upsertAggregator', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      actingOrgId: 'platform-org-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
  });

  it('returns ok with org_id on success', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(UPSERT_AGGREGATOR_RESPONSE));

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test Aggregator',
      slug: 'test-aggregator',
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value.org_id).toBe('org-123');
  });

  it('returns SIGNALSTACK_CONFIG_MISSING when actingOrgId is not configured', async () => {
    const writerNoOrg = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
    });

    const result = await writerNoOrg.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test',
      slug: 'test',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_CONFIG_MISSING');
  });

  it('returns SIGNALSTACK_INPUT_INVALID when external_id is missing', async () => {
    const result = await writer.upsertAggregator({
      external_id: '',
      name: 'Test',
      slug: 'test',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_INPUT_INVALID');
  });

  it('maps a non-2xx response to UpstreamError', async () => {
    fetchMock.mockResolvedValueOnce(
      errJsonResponse(409, { error: 'DUPLICATE_SLUG', message: 'slug taken' }),
    );

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test Aggregator',
      slug: 'test-aggregator',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_CONFLICT');
    expect(result.error.message).toContain('slug taken');
  });

  it('falls back to a bare status message when the error body has no upstream message', async () => {
    fetchMock.mockResolvedValueOnce(errTextResponse(500, ''));

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test Aggregator',
      slug: 'test-aggregator',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toBe('signalstack aggregator upsert returned 500');
  });

  it('returns SIGNALSTACK_BAD_RESPONSE when org_id is missing from payload', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse({ external_id: 'ext-abc', name: 'Test' }));

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test',
      slug: 'test',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
  });

  it('returns SIGNALSTACK_TRANSPORT_FAILED when fetch throws', async () => {
    fetchMock.mockRejectedValueOnce(new Error('network down'));

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test',
      slug: 'test',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
  });

  it('maps an aborted (timed-out) request to SIGNALSTACK_TIMEOUT', async () => {
    const abortError = new Error('The operation was aborted');
    abortError.name = 'AbortError';
    fetchMock.mockRejectedValueOnce(abortError);

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test',
      slug: 'test',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TIMEOUT');
  });
});

// ---------------------------------------------------------------------------

// ---------------------------------------------------------------------------
// requestWithRetry — transient-failure retry/backoff (error-handling.md rule)
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter — retry/backoff', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 2,
      retryBaseMs: 0, // no real delay in tests
    });
  });

  it('retries a 5xx and succeeds on the next attempt', async () => {
    fetchMock
      .mockResolvedValueOnce(errTextResponse(503, 'Service Unavailable'))
      .mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('retries a 429 and succeeds on the next attempt', async () => {
    fetchMock
      .mockResolvedValueOnce(errTextResponse(429, 'Too Many Requests'))
      .mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('exhausts retries on a persistent 5xx and maps the final status', async () => {
    fetchMock.mockResolvedValue(errTextResponse(500, 'Internal Server Error'));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_SERVER_ERROR');
    // maxRetries (2) + initial attempt = 3 total.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('retries a thrown transport error and succeeds on the next attempt', async () => {
    fetchMock
      .mockRejectedValueOnce(new Error('connection reset'))
      .mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('exhausts retries on a persistent transport error → SIGNALSTACK_TRANSPORT_FAILED', async () => {
    fetchMock.mockRejectedValue(new Error('connection refused'));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TRANSPORT_FAILED');
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('does NOT retry a non-transient 4xx (400)', async () => {
    fetchMock.mockResolvedValue(errJsonResponse(400, { error: 'BAD' }));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_REQUEST');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('actually waits a positive backoff delay between attempts', async () => {
    const delayedWriter = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 1,
      retryBaseMs: 5, // small but > 0 so the real setTimeout branch runs
    });
    fetchMock
      .mockResolvedValueOnce(errTextResponse(503, 'Service Unavailable'))
      .mockResolvedValueOnce(okJsonResponse(CANONICAL_DASHBOARD_PAYLOAD));

    const result = await delayedWriter.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});

// ---------------------------------------------------------------------------
// probeUser() — http-level reshape + back-compat (no fake)
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter correlation-id forwarding', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      actingOrgId: 'org-default',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
  });

  /** Reads the headers object of the Nth captured fetch call. */
  function headersOf(callIndex = 0): Record<string, string> {
    return (fetchMock.mock.calls[callIndex]?.[1]?.headers ?? {}) as Record<string, string>;
  }

  it('forwards x-request-id when requestId is set on the input', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(ONBOARD_RESPONSE));
    await writer.onboard({
      actingOrgId: 'org-abc',
      requestId: 'trace-xyz-1',
      name: 'Asha',
      phoneNumber: '+919876543210',
      terms_accepted: true,
      privacy_accepted: true,
      channel: 'link',
      source_id: 'link-1',
      idempotencyKey: 'link-1:row',
      network: 'blue_dot',
      domain: 'seeker',
      item_type: 'profile_1.0',
      profile: { occupation: 'carpenter' },
    });
    expect(headersOf()['x-request-id']).toBe('trace-xyz-1');
    // The existing headers are still present.
    expect(headersOf()['x-acting-org-id']).toBe('org-abc');
    expect(headersOf()['x-api-key']).toBe('test-key');
  });

  it('omits x-request-id when requestId is absent', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse(ONBOARD_RESPONSE));
    await writer.onboard({
      actingOrgId: 'org-abc',
      name: 'Asha',
      phoneNumber: '+919876543210',
      terms_accepted: true,
      privacy_accepted: true,
      channel: 'link',
      source_id: 'link-1',
      idempotencyKey: 'link-1:row',
      network: 'blue_dot',
      domain: 'seeker',
      item_type: 'profile_1.0',
      profile: { occupation: 'carpenter' },
    });
    expect('x-request-id' in headersOf()).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// Response contract: the shapes Signals sends, and what a bad response carries
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter — Signals response contract', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  /** A participant value that must never reach an error's details. */
  const PARTICIPANT_PHONE = '+919800000001';

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      actingOrgId: 'platform-org-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
  });

  const onboardInput = {
    actingOrgId: 'org-abc',
    name: 'Asha',
    phoneNumber: PARTICIPANT_PHONE,
    channel: 'bulk' as const,
    source_id: 'src-1',
    idempotencyKey: 'src-1:1',
    network: 'blue_dot',
    domain: 'seeker',
    item_type: 'profile_1.0',
    profile: { name: 'Asha' },
  };

  it('upsertAggregator builds the aggregator from the input when Signals returns { org_id, created }', async () => {
    fetchMock.mockResolvedValueOnce(okJsonResponse({ org_id: 'org_1', created: true }));

    const result = await writer.upsertAggregator({
      external_id: 'ext-abc',
      name: 'Test Aggregator',
      slug: 'test-aggregator',
      metadata: { region: 'south' },
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value).toEqual({
      org_id: 'org_1',
      external_id: 'ext-abc',
      name: 'Test Aggregator',
      slug: 'test-aggregator',
      metadata: { region: 'south' },
    });
  });

  it('onboard does not put participant data on a malformed account reply', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        account_id: 'acc-1',
        held_items: [{ item_network: 'blue_dot', item_state: { phone: PARTICIPANT_PHONE } }],
      }),
    );

    const result = await writer.onboard(onboardInput);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(JSON.stringify(result.error.toJSON())).not.toContain(PARTICIPANT_PHONE);
  });

  it('probeUser does not put participant data on a bad-response error', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        data: [
          {
            account_id: 'acc-1',
            held_items: [{ item_network: 'blue_dot', item_state: { phone: PARTICIPANT_PHONE } }],
          },
        ],
      }),
    );

    const result = await writer.probeUser({
      actingOrgId: 'org-abc',
      phoneNumber: PARTICIPANT_PHONE,
      network: 'blue_dot',
      domain: 'seeker',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(JSON.stringify(result.error.toJSON())).not.toContain(PARTICIPANT_PHONE);
  });

  it('probeUser reports the field path of a non-array held_items field', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({ data: [{ account_id: 'acc-1', held_items: 'nope' }] }),
    );

    const result = await writer.probeUser({
      actingOrgId: 'org-abc',
      email: 'asha@example.com',
      network: 'blue_dot',
      domain: 'seeker',
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.details).toEqual({
      issues: [{ path: 'data.0.held_items', code: 'invalid_type' }],
    });
  });

  it('fetchDashboard accepts a null last_computed_at and keeps fields it does not model', async () => {
    const payload = {
      ...CANONICAL_DASHBOARD_PAYLOAD,
      by_domain: {
        seeker: {
          ...CANONICAL_DASHBOARD_PAYLOAD.by_domain.seeker,
          rollup: { ...CANONICAL_DASHBOARD_PAYLOAD.by_domain.seeker.rollup, extra_metric: 7 },
          extra_slice_field: 'kept',
        },
      },
      metadata: { last_computed_at: null, ttl_seconds: 3600, refreshed: true },
      extra_top_field: { kept: true },
    };
    fetchMock.mockResolvedValueOnce(okJsonResponse(payload));

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value).toEqual(payload);
  });

  it('fetchDashboard rejects a rollup without total_users and names the path', async () => {
    const { total_users: _omitted, ...rollup } =
      CANONICAL_DASHBOARD_PAYLOAD.by_domain.seeker.rollup;
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        ...CANONICAL_DASHBOARD_PAYLOAD,
        by_domain: { seeker: { ...CANONICAL_DASHBOARD_PAYLOAD.by_domain.seeker, rollup } },
      }),
    );

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.details).toEqual({
      issues: [{ path: 'by_domain.seeker.rollup.total_users', code: 'invalid_type' }],
    });
  });

  it('fetchDecryptedProfiles keeps the contact block Signals returns', async () => {
    const row = {
      item_id: 'item-1',
      item_network: 'blue_dot',
      item_domain: 'seeker',
      item_type: 'profile_1.0',
      item_state: {},
      contact: {
        name: { value: 'Asha', source: 'item' },
        phone: { value: null, source: null },
      },
      verification_status: 'pending',
      verified_fields: [],
      created_at: '2026-06-26T12:03:04.686Z',
      updated_at: '2026-06-26T12:03:04.686Z',
    };
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({ data: [{ ...row, item_locations: [{ lat: 12.9, lng: 77.6 }] }] }),
    );

    const result = await writer.fetchDecryptedProfiles({
      actingOrgId: 'org-abc',
      itemIds: ['item-1'],
      contact: true,
    });

    expect(result.success).toBe(true);
    if (!result.success) return;
    expect(result.value).toEqual({ profiles: [{ ...row, signed_at: null }], skipped: [] });
  });

  it('fetchDecryptedProfiles rejects a row whose item_state is not an object, without its values', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        data: [
          {
            item_id: 'item-1',
            item_network: 'blue_dot',
            item_domain: 'seeker',
            item_type: 'profile_1.0',
            item_state: PARTICIPANT_PHONE,
            verification_status: 'pending',
            verified_fields: [],
            signed_at: null,
            created_at: '2026-06-26T12:03:04.686Z',
            updated_at: '2026-06-26T12:03:04.686Z',
          },
        ],
      }),
    );

    const result = await writer.fetchDecryptedProfiles({
      actingOrgId: 'org-abc',
      itemIds: ['item-1'],
    });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
    expect(result.error.details).toEqual({
      issues: [{ path: 'data.0.item_state', code: 'invalid_type' }],
    });
    expect(JSON.stringify(result.error.toJSON())).not.toContain(PARTICIPANT_PHONE);
  });
});

// ---------------------------------------------------------------------------
// Bodies that must not reach an error
// ---------------------------------------------------------------------------

describe('HttpSignalStackWriter — error bodies', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  /** A participant value that must never reach an error. */
  const PARTICIPANT_PHONE = '+919800000002';

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      actingOrgId: 'platform-org-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
  });

  const onboardInput = {
    actingOrgId: 'org-abc',
    name: 'Asha',
    phoneNumber: PARTICIPANT_PHONE,
    channel: 'bulk' as const,
    source_id: 'src-1',
    idempotencyKey: 'src-1:1',
    network: 'blue_dot',
    domain: 'seeker',
    item_type: 'profile_1.0',
    profile: { name: 'Asha' },
  };

  /** One call per JSON-reading operation, so each case runs against all of them. */
  const jsonOperations: Array<
    [string, (w: HttpSignalStackWriter) => Promise<{ success: boolean }>]
  > = [
    ['account create', (w) => w.onboard(onboardInput)],
    [
      'aggregator upsert',
      (w) => w.upsertAggregator({ external_id: 'ext', name: 'Agg', slug: 'agg' }),
    ],
    ['dashboard', (w) => w.fetchDashboard({ actingOrgId: 'org-abc' })],
    [
      'profile read',
      (w) => w.fetchDecryptedProfiles({ actingOrgId: 'org-abc', itemIds: ['item-1'] }),
    ],
    [
      'probe',
      (w) =>
        w.probeUser({
          actingOrgId: 'org-abc',
          phoneNumber: PARTICIPANT_PHONE,
          network: 'blue_dot',
          domain: 'seeker',
        }),
    ],
  ];

  it.each(jsonOperations)(
    '%s: a 2xx body that is not JSON is SIGNALSTACK_BAD_RESPONSE without the body text',
    async (operation, call) => {
      const bodyText = `<html>proxy error for ${PARTICIPANT_PHONE}</html>`;
      fetchMock.mockResolvedValueOnce(new Response(bodyText, { status: 200 }));

      const result = await call(writer);

      expect(result.success).toBe(false);
      if (result.success || !('error' in result) || !(result.error instanceof Error)) return;
      const error = result.error as unknown as { code: string; toJSON(): unknown };
      expect(error.code).toBe('SIGNALSTACK_BAD_RESPONSE');
      expect((result.error as Error).message).toContain(operation);
      expect(JSON.stringify(error.toJSON())).not.toContain(PARTICIPANT_PHONE);
    },
  );

  it.each(jsonOperations)(
    '%s: a non-2xx error does not carry the raw Signals body',
    async (_operation, call) => {
      fetchMock.mockResolvedValueOnce(
        errJsonResponse(400, {
          error: 'INVALID_ITEM_STATE',
          message: 'bad',
          echo: PARTICIPANT_PHONE,
        }),
      );

      const result = await call(writer);

      expect(result.success).toBe(false);
      if (result.success || !('error' in result)) return;
      const details = (result.error as { details?: Record<string, unknown> }).details;
      expect(details?.status).toBe(400);
      expect(details).not.toHaveProperty('body');
      expect(JSON.stringify(details)).not.toContain(PARTICIPANT_PHONE);
    },
  );

  it('onboard keeps the fields the worker reads on a non-2xx error', async () => {
    fetchMock.mockResolvedValueOnce(
      errJsonResponse(400, {
        error: 'INVALID_ITEM_STATE',
        message: 'Invalid item_state',
        fields: { phone: 'must be E.164' },
      }),
    );

    const result = await writer.onboard(onboardInput);

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.details).toEqual({
      status: 400,
      signalsMessage: 'Invalid item_state',
      upstreamCode: 'INVALID_ITEM_STATE',
      signalsFields: { phone: 'must be E.164' },
    });
  });

  it('a non-Error AbortError thrown by fetch maps to SIGNALSTACK_TIMEOUT', async () => {
    fetchMock.mockRejectedValueOnce({ name: 'AbortError', message: 'aborted' });

    const result = await writer.fetchDashboard({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('SIGNALSTACK_TIMEOUT');
  });

  it('keeps at most 10 issues for one bad response', async () => {
    const badRow = { item_id: 1, item_state: {} };
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({ data: Array.from({ length: 15 }, () => badRow) }),
    );

    const result = await writer.fetchDecryptedProfiles({ actingOrgId: 'org-abc', itemIds: ['i'] });

    expect(result.success).toBe(false);
    if (result.success) return;
    const issues = (result.error.details as { issues: unknown[] }).issues;
    expect(issues).toHaveLength(10);
  });

  it('a bad-response message never contains a received value', async () => {
    fetchMock.mockResolvedValueOnce(
      okJsonResponse({
        data: [
          {
            item_id: 'item-1',
            item_network: 'blue_dot',
            item_domain: 'seeker',
            item_type: 'profile_1.0',
            item_state: {},
            contact: { phone: { value: PARTICIPANT_PHONE, source: PARTICIPANT_PHONE } },
            verification_status: 'pending',
            verified_fields: [],
            signed_at: null,
            created_at: '2026-06-26T12:03:04.686Z',
            updated_at: '2026-06-26T12:03:04.686Z',
          },
        ],
      }),
    );

    const result = await writer.fetchDecryptedProfiles({ actingOrgId: 'org-abc', itemIds: ['i'] });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.message).toContain('data.0.contact.phone.source');
    expect(result.error.message).not.toContain(PARTICIPANT_PHONE);
    expect(JSON.stringify(result.error.toJSON())).not.toContain(PARTICIPANT_PHONE);
  });
});

describe('HttpSignalStackWriter.exportDashboardCsv — error body', () => {
  it('a non-2xx error does not carry the raw Signals body', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(errTextResponse(400, 'echo +919800000003'));
    const writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });

    const result = await writer.exportDashboardCsv({ actingOrgId: 'org-abc' });

    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.details).toEqual({ status: 400 });
  });
});

describe('HttpSignalStackWriter — non-JSON error bodies', () => {
  let fetchMock: ReturnType<typeof vi.fn>;
  let writer: HttpSignalStackWriter;

  /** A participant value that must never reach an error. */
  const PARTICIPANT_PHONE = '+919800000004';

  beforeEach(() => {
    fetchMock = vi.fn();
    writer = new HttpSignalStackWriter({
      baseUrl: 'http://signalstack.test',
      apiKey: 'test-key',
      actingOrgId: 'platform-org-1',
      fetchImpl: fetchMock as unknown as typeof fetch,
      maxRetries: 0,
    });
  });

  const calls: Array<[string, (w: HttpSignalStackWriter) => Promise<unknown>]> = [
    [
      'account create',
      (w) =>
        w.onboard({
          actingOrgId: 'org-abc',
          name: 'Asha',
          phoneNumber: PARTICIPANT_PHONE,
          channel: 'bulk',
          source_id: 'src-1',
          idempotencyKey: 'src-1:1',
          network: 'blue_dot',
          domain: 'seeker',
          item_type: 'profile_1.0',
          profile: { name: 'Asha' },
        }),
    ],
    ['aggregator upsert', (w) => w.upsertAggregator({ external_id: 'e', name: 'n', slug: 's' })],
    ['dashboard', (w) => w.fetchDashboard({ actingOrgId: 'org-abc' })],
    ['dashboard export', (w) => w.exportDashboardCsv({ actingOrgId: 'org-abc' })],
    ['profile read', (w) => w.fetchDecryptedProfiles({ actingOrgId: 'org-abc', itemIds: ['i'] })],
    [
      'probe',
      (w) =>
        w.probeUser({
          actingOrgId: 'org-abc',
          phoneNumber: PARTICIPANT_PHONE,
          network: 'blue_dot',
          domain: 'seeker',
        }),
    ],
  ];

  it.each(calls)(
    '%s: a non-JSON error body is not copied into the message',
    async (operation, call) => {
      fetchMock.mockResolvedValueOnce(
        errTextResponse(502, `<html>bad gateway for ${PARTICIPANT_PHONE}</html>`),
      );

      const result = (await call(writer)) as { success: boolean; error?: Error };

      expect(result.success).toBe(false);
      expect(result.error?.message).toBe(`signalstack ${operation} returned 502`);
    },
  );
});
