/**
 * BFF route test: POST /api/console/org/home/setup, the network admin setting
 * up its own team. Forwards to the API with the caller's token and drops the
 * cached console actor when the team now exists (a 201, or a 409 for a team
 * set up elsewhere), so My Team stops pointing at the setup page at once.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { NextRequest } from 'next/server';
import { SessionStoreFake, buildSessionData } from '@/lib/session/testing';
import type { MeResponse } from '@aggregator-dpg/shared-primitives/user-org';

const store = new SessionStoreFake({ ttlSec: 60 });
vi.mock('@/lib/session', () => ({ getSessionStore: () => store }));
vi.mock('@/lib/upstream-client', () => ({ callApi: vi.fn() }));

import { POST } from '@/app/api/console/org/home/setup/route';
import { callApi } from '@/lib/upstream-client';
import { SESSION_COOKIE } from '@/lib/cookies';

const SID = 'sess-home-setup';
const PORTAL = 'http://portal.test';
const body = { display_name: 'Network Team', serves: ['seeker'] };

const me: MeResponse = {
  kind: 'admin',
  user: { id: 'na-1', contact: { name: 'Admin', email: 'na@example.com', phone: null } },
  orgs: [],
  is_network_admin: true,
  own_coordinator_account_id: null,
};

function post(headers: Record<string, string> = {}) {
  return POST(
    new NextRequest(`${PORTAL}/api/console/org/home/setup`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        origin: PORTAL,
        cookie: `${SESSION_COOKIE}=${SID}`,
        ...headers,
      },
      body: JSON.stringify(body),
    }),
  );
}

const json = (b: unknown, status: number) =>
  new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json' } });

const cachedMe = async () => {
  const session = await store.get(SID);
  return session.ok ? session.value.consoleActor?.me : undefined;
};

describe('POST /api/console/org/home/setup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.PUBLIC_PORTAL_URL;
    store.seed([{ sid: SID, data: buildSessionData({ consoleActor: { me, at: Date.now() } }) }]);
  });

  it('forwards the body to the API and drops the cached console actor', async () => {
    vi.mocked(callApi).mockResolvedValue(json({ org_id: 'o-1', coordinator_id: 'c-1' }, 201));
    const res = await post();
    expect(res.status).toBe(201);
    expect(await res.json()).toEqual({ org_id: 'o-1', coordinator_id: 'c-1' });
    expect(callApi).toHaveBeenCalledWith('/v1/org/home/setup', { method: 'POST', body });
    expect(await cachedMe()).toBeUndefined();
  });

  it('drops the cached actor on 409 HOME_ORG_EXISTS, passing the refusal through', async () => {
    vi.mocked(callApi).mockResolvedValue(
      json({ error: { code: 'HOME_ORG_EXISTS', title: 'Team already set up' } }, 409),
    );
    const res = await post();
    expect(res.status).toBe(409);
    expect(await res.json()).toMatchObject({ error: { code: 'HOME_ORG_EXISTS' } });
    expect(await cachedMe()).toBeUndefined();
  });

  it('keeps the cached actor when the form is refused', async () => {
    vi.mocked(callApi).mockResolvedValue(
      json({ error: { code: 'SCHEMA_VALIDATION', title: 'Invalid input' } }, 400),
    );
    const res = await post();
    expect(res.status).toBe(400);
    expect(await cachedMe()).toEqual(me);
  });

  it('refuses a cross-site request without calling the API', async () => {
    const res = await post({ origin: 'http://evil.test' });
    expect(res.status).toBe(403);
    expect(callApi).not.toHaveBeenCalled();
    expect(await cachedMe()).toEqual(me);
  });
});
