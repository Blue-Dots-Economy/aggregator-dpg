/**
 * Unit tests for storing a coordinator's offline token with a job.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { FastifyRequest } from 'fastify';
import { InMemoryJobTokenStore } from '@aggregator-dpg/queue/job-token/testing';
import type { JobToken } from '@aggregator-dpg/queue/job-token';
import { err } from '@aggregator-dpg/shared-primitives/result';
import { UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import {
  _setJobTokenStore,
  checkJobToken,
  getJobTokenStore,
  jobTokenRequired,
  saveJobToken,
  type JobSubmitter,
} from './index.js';
import { config } from '../../config.js';

function jwt(payload: Record<string, unknown>): string {
  const b64 = (o: unknown) => Buffer.from(JSON.stringify(o)).toString('base64url');
  return `${b64({ alg: 'HS512' })}.${b64(payload)}.sig`;
}

const offline = jwt({ sub: 'kc-1', azp: 'aggregator-portal', typ: 'Offline' });

function req(token?: string): FastifyRequest {
  return {
    headers: token === undefined ? {} : { 'x-job-refresh-token': token },
    log: { info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  } as unknown as FastifyRequest;
}

const coordinator = { subject: 'kc-1', acting: false };

/** Check then save, as the bulk start route does. */
function storeJobToken(r: FastifyRequest, key: string, who: JobSubmitter) {
  return saveJobToken(r.log, key, checkJobToken(r, who));
}

describe('checkJobToken + saveJobToken', () => {
  let store: InMemoryJobTokenStore;

  beforeEach(() => {
    store = new InMemoryJobTokenStore();
    _setJobTokenStore(store);
  });

  afterEach(() => {
    _setJobTokenStore(undefined);
  });

  it("stores the coordinator's own offline token for the upload's key lifetime", async () => {
    const r = await storeJobToken(req(offline), 'bu:u1:token', coordinator);
    expect(r).toEqual({ stored: true });
    expect(store.tokens.get('bu:u1:token')).toEqual<JobToken>({
      clientId: 'aggregator-portal',
      subject: 'kc-1',
      refreshToken: offline,
    });
    expect(store.ttls.get('bu:u1:token')).toBe(config.BULK_UPLOAD_REDIS_TTL_SECONDS);
  });

  it('uses the first value of a repeated header', async () => {
    const r = req();
    r.headers['x-job-refresh-token'] = [offline, 'other'];
    expect(await storeJobToken(r, 'k', coordinator)).toEqual({ stored: true });
  });

  it.each([
    ['missing', undefined, coordinator],
    ['acting', offline, { subject: 'kc-1', acting: true }],
    ['malformed', 'opaque', coordinator],
    ['not_offline', jwt({ sub: 'kc-1', azp: 'aggregator-portal', typ: 'Refresh' }), coordinator],
    ['subject_mismatch', offline, { subject: 'kc-2', acting: false }],
    ['client_not_allowed', jwt({ sub: 'kc-1', azp: 'signals-ui', typ: 'Offline' }), coordinator],
  ] as const)('skips (%s) and leaves the job on the service token', async (reason, token, who) => {
    const r = req(token);
    expect(await storeJobToken(r, 'k', who)).toEqual({ stored: false, reason });
    expect(store.tokens.size).toBe(0);
    expect(r.log.warn).toHaveBeenCalledWith(expect.objectContaining({ reason }));
  });

  it('deletes a token stored by an earlier start when this one has none', async () => {
    await store.put(
      'k',
      { clientId: 'aggregator-portal', subject: 'kc-9', refreshToken: 'old' },
      60,
    );
    await storeJobToken(req(), 'k', coordinator);
    expect(store.tokens.has('k')).toBe(false);
  });

  it('reports store_failed when the store fails', async () => {
    vi.spyOn(store, 'put').mockResolvedValueOnce(
      err(new UpstreamError('down', { code: 'JOB_TOKEN_STORE_UNAVAILABLE' })),
    );
    const r = req(offline);
    expect(await storeJobToken(r, 'k', coordinator)).toEqual({
      stored: false,
      reason: 'store_failed',
    });
    expect(r.log.error).toHaveBeenCalled();
  });

  it('does nothing while the feature is off', async () => {
    _setJobTokenStore(null);
    expect(await storeJobToken(req(offline), 'k', coordinator)).toEqual({
      stored: false,
      reason: 'disabled',
    });
  });
});

describe('jobTokenRequired', () => {
  afterEach(() => {
    config.JOB_TOKEN_REQUIRED = false;
  });

  it('never refuses while JOB_TOKEN_REQUIRED is off', () => {
    expect(jobTokenRequired({ ok: false, reason: 'missing' })).toBe(false);
  });

  it('refuses a start without a usable token once required', () => {
    config.JOB_TOKEN_REQUIRED = true;
    expect(jobTokenRequired({ ok: false, reason: 'missing' })).toBe(true);
    expect(
      jobTokenRequired({
        ok: true,
        token: { clientId: 'aggregator-portal', subject: 'kc-1', refreshToken: offline },
      }),
    ).toBe(false);
  });

  it('lets an owner acting as its coordinator through on the service token', () => {
    config.JOB_TOKEN_REQUIRED = true;
    expect(jobTokenRequired({ ok: false, reason: 'acting' })).toBe(false);
  });
});

describe('getJobTokenStore', () => {
  afterEach(() => {
    _setJobTokenStore(undefined);
    delete (config as { JOB_TOKEN_KEY?: string }).JOB_TOKEN_KEY;
  });

  it('is null while JOB_TOKEN_KEY is unset', () => {
    _setJobTokenStore(undefined);
    expect(getJobTokenStore()).toBeNull();
  });

  it('builds a Redis store when JOB_TOKEN_KEY is set', () => {
    _setJobTokenStore(undefined);
    (config as { JOB_TOKEN_KEY?: string }).JOB_TOKEN_KEY = Buffer.alloc(32).toString('base64');
    const s = getJobTokenStore();
    expect(s).not.toBeNull();
    expect(getJobTokenStore()).toBe(s);
  });
});
