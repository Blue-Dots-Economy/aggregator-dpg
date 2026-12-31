import { describe, it, expect, vi, afterEach } from 'vitest';
import { verificationService } from '@/services/verification.service';
import { HttpError } from '@/services/http';
import { ResponseShapeError } from '@/lib/response-shape-error';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const screenBody = {
  item_id: 'it/1',
  values: { name: 'Asha' },
  status: 'pending',
  required: ['name'],
  optional: [],
  missing_required: [],
  changed_fields: [],
  fields_to_check_again: [],
  verified_by: null,
  verified_by_name: null,
  verified_at: null,
  review_version: 'rv-1',
  fields: { name: { state: 'not_checked', required: true } },
  needs_review: true,
  required_verified: 0,
  required_total: 1,
  signed_at: null,
};

describe('verificationService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reads the verify screen with the item id encoded', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(screenBody));
    await expect(verificationService.screen('it/1')).resolves.toEqual(screenBody);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('/api/participants/it%2F1/verification');
  });

  it('refuses a screen of the wrong shape', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json({ item_id: 'x' }));
    await expect(verificationService.screen('x')).rejects.toBeInstanceOf(ResponseShapeError);
  });

  it('posts the ticks with the review version and the retry key', async () => {
    const saved = {
      status: 'pending',
      verified_at: '2026-12-09T00:00:00Z',
      signed: false,
      signed_at: null,
      verified_fields: ['name'],
    };
    const fetchSpy = vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(json(saved));
    await expect(
      verificationService.verify('it-1', {
        verify: ['name'],
        revoke: ['skills'],
        reviewVersion: 'rv-1',
        idempotencyKey: 'key-1',
      }),
    ).resolves.toEqual(saved);
    const [url, init] = fetchSpy.mock.calls[0] ?? [];
    expect(url).toBe('/api/participants/it-1/verify');
    expect(init?.method).toBe('POST');
    expect(new Headers(init?.headers).get('Idempotency-Key')).toBe('key-1');
    expect(init?.body).toBe(
      JSON.stringify({ verify: ['name'], revoke: ['skills'], review_version: 'rv-1' }),
    );
  });

  it('throws the API error code on a refusal', async () => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValueOnce(
      json({ error: { code: 'DETAILS_CHANGED' } }, 409),
    );
    const failure = verificationService.verify('it-1', {
      verify: ['name'],
      revoke: [],
      reviewVersion: 'rv-0',
      idempotencyKey: 'key-2',
    });
    await expect(failure).rejects.toBeInstanceOf(HttpError);
    await expect(failure).rejects.toMatchObject({ status: 409, code: 'DETAILS_CHANGED' });
  });
});
