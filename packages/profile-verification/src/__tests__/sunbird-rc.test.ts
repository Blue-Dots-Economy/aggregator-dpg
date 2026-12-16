import { describe, it, expect, vi } from 'vitest';
import { SunbirdRcCredentialService } from '../sunbird-rc.js';

type Route = (body: unknown) => Response;

function json(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), { status });
}

/** Builds a service whose fetch answers by `METHOD path`. */
function serviceWith(routes: Record<string, Route>) {
  const calls: string[] = [];
  const fetchImpl = vi.fn<typeof fetch>(async (input, init) => {
    const url = new URL(String(input));
    const key = `${init?.method ?? 'GET'} ${url.pathname}`;
    calls.push(key);
    const route = routes[key];
    if (!route) return json(599, { unexpected: key });
    return route(init?.body ? JSON.parse(String(init.body)) : undefined);
  });
  const service = new SunbirdRcCredentialService({
    baseUrl: 'http://identity:3332/',
    didHost: 'localhost:3332',
    timeoutMs: 1000,
    fetchImpl,
  });
  return { service, calls };
}

const DID = 'did:web:localhost%3A3332:org-17';
const RESOLVE = `GET /did/resolve/${encodeURIComponent(DID)}`;
const SIGNED = {
  check: true,
  proof: { type: 'Ed25519Signature2020', verificationMethod: `${DID}#key-0`, proofValue: 'z1' },
};

describe('SunbirdRcCredentialService', () => {
  it('builds the DID on the configured host, with the port encoded', () => {
    const { service } = serviceWith({});
    expect(service.issuerDid('org-17')).toEqual({ success: true, value: DID });
  });

  it('refuses an org id a DID cannot carry', () => {
    const { service } = serviceWith({});
    const did = service.issuerDid('org:17');
    expect(did.success).toBe(false);
    if (did.success) return;
    expect(did.error.code).toBe('ISSUER_ID_INVALID');
  });

  it('creates a missing DID and checks its key', async () => {
    let generated: unknown;
    const { service, calls } = serviceWith({
      'GET /health': () => json(200, { status: 'ok' }),
      [RESOLVE]: () => json(404, { message: 'not found' }),
      'POST /did/generate': (body) => {
        generated = body;
        return json(201, [{ id: DID }]);
      },
      'POST /utils/sign': () => json(201, SIGNED),
    });
    const result = await service.registerIssuer('org-17');
    expect(result).toEqual({ success: true, value: { did: DID, created: true } });
    expect(calls).toEqual(['GET /health', RESOLVE, 'POST /did/generate', 'POST /utils/sign']);
    expect(generated).toEqual({
      content: [{ method: 'web', id: DID, alsoKnownAs: ['bluedots-org:org-17'], services: [] }],
    });
  });

  it('does not create a DID that exists, but still checks its key', async () => {
    const { service, calls } = serviceWith({
      'GET /health': () => json(200, {}),
      [RESOLVE]: () => json(200, { id: DID, verificationMethod: [{ id: `${DID}#key-0` }] }),
      'POST /utils/sign': () => json(201, SIGNED),
    });
    const result = await service.registerIssuer('org-17');
    expect(result).toEqual({ success: true, value: { did: DID, created: false } });
    expect(calls).not.toContain('POST /did/generate');
  });

  it('reports a DID whose key cannot sign', async () => {
    const { service } = serviceWith({
      'GET /health': () => json(200, {}),
      [RESOLVE]: () => json(200, { id: DID }),
      'POST /utils/sign': () => json(500, { message: 'Error signing the document' }),
    });
    const result = await service.registerIssuer('org-17');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('ISSUER_KEY_MISSING');
  });

  it('creates nothing when the health check fails', async () => {
    const { service, calls } = serviceWith({ 'GET /health': () => json(503, { status: 'error' }) });
    const result = await service.registerIssuer('org-17');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('CREDENTIAL_SERVICE_UNHEALTHY');
    expect(calls).toEqual(['GET /health']);
  });

  it('reports a failed generate as unavailable', async () => {
    const { service } = serviceWith({
      'GET /health': () => json(200, {}),
      [RESOLVE]: () => json(404, {}),
      'POST /did/generate': () => json(500, { message: 'Error writing private key to vault' }),
    });
    const result = await service.registerIssuer('org-17');
    expect(result.success).toBe(false);
    if (result.success) return;
    expect(result.error.code).toBe('CREDENTIAL_SERVICE_UNAVAILABLE');
  });

  it('reads a resolve answer that is an array', async () => {
    const { service } = serviceWith({ [RESOLVE]: () => json(200, [{ id: DID }]) });
    const result = await service.resolveIssuer(DID);
    expect(result.success && result.value?.id).toBe(DID);
  });

  it('treats a resolve 500 as unavailable', async () => {
    const { service } = serviceWith({ [RESOLVE]: () => json(500, {}) });
    const result = await service.resolveIssuer(DID);
    expect(result.success).toBe(false);
  });

  it('maps sign 404 to SIGNER_NOT_FOUND and 500 to SIGNING_FAILED', async () => {
    const notFound = serviceWith({ 'POST /utils/sign': () => json(404, {}) });
    const failed = serviceWith({ 'POST /utils/sign': () => json(500, {}) });
    const a = await notFound.service.signRecord(DID, { x: 1 });
    const b = await failed.service.signRecord(DID, { x: 1 });
    expect(!a.success && a.error.code).toBe('SIGNER_NOT_FOUND');
    expect(!b.success && b.error.code).toBe('SIGNING_FAILED');
  });

  it('refuses a signed reply without a proof', async () => {
    const { service } = serviceWith({ 'POST /utils/sign': () => json(201, { x: 1 }) });
    const result = await service.signRecord(DID, { x: 1 });
    expect(!result.success && result.error.code).toBe('CREDENTIAL_SERVICE_UNAVAILABLE');
  });

  it('maps a transport failure to unavailable', async () => {
    const service = new SunbirdRcCredentialService({
      baseUrl: 'http://identity:3332',
      didHost: 'localhost:3332',
      timeoutMs: 1000,
      fetchImpl: async () => {
        throw new TypeError('fetch failed');
      },
    });
    const result = await service.signRecord(DID, { x: 1 });
    expect(!result.success && result.error.code).toBe('CREDENTIAL_SERVICE_UNAVAILABLE');
  });

  it('ends ok when generate fails because another call created the DID first', async () => {
    let resolves = 0;
    const { service } = serviceWith({
      'GET /health': () => json(200, {}),
      [RESOLVE]: () => (resolves++ === 0 ? json(404, {}) : json(200, { id: DID })),
      'POST /did/generate': () => json(500, { message: 'Error writing DID to database' }),
      'POST /utils/sign': () => json(201, SIGNED),
    });
    expect(await service.registerIssuer('org-17')).toEqual({
      success: true,
      value: { did: DID, created: false },
    });
  });

  it('reports a DID half-created by a failed generate as missing its key', async () => {
    let resolves = 0;
    const { service } = serviceWith({
      'GET /health': () => json(200, {}),
      [RESOLVE]: () => (resolves++ === 0 ? json(404, {}) : json(200, { id: DID })),
      'POST /did/generate': () => json(500, { message: 'Error writing private key to vault' }),
      'POST /utils/sign': () => json(500, { message: 'Error signing the document' }),
    });
    const result = await service.registerIssuer('org-17');
    expect(!result.success && result.error.code).toBe('ISSUER_KEY_MISSING');
  });

  it('reports a resolve that went to the web as misconfigured', async () => {
    const { service } = serviceWith({
      [RESOLVE]: () => json(500, { message: `Error fetching DID: ${DID} from web` }),
    });
    const result = await service.resolveIssuer(DID);
    expect(!result.success && result.error.code).toBe('CREDENTIAL_SERVICE_MISCONFIGURED');
  });

  it('keeps a database resolve failure retryable', async () => {
    const { service } = serviceWith({
      [RESOLVE]: () => json(500, { message: `Error fetching DID: ${DID} from db` }),
    });
    const result = await service.resolveIssuer(DID);
    expect(!result.success && result.error.code).toBe('CREDENTIAL_SERVICE_UNAVAILABLE');
  });

  it('does not retry a sign request the service refused', async () => {
    const { service } = serviceWith({
      'POST /utils/sign': () => json(400, { message: 'bad DTO' }),
    });
    const result = await service.signRecord(DID, { x: 1 });
    expect(!result.success && result.error.code).toBe('SIGN_REJECTED');
  });

  it('refuses a proof made with another DID', async () => {
    const { service } = serviceWith({
      'POST /utils/sign': () =>
        json(201, {
          proof: { type: 't', verificationMethod: 'did:web:other:x#key-0', proofValue: 'z' },
        }),
    });
    const result = await service.signRecord(DID, { x: 1 });
    expect(!result.success && result.error.code).toBe('SIGN_REJECTED');
  });
});
