/**
 * Sunbird RC adapter of the Credential-Service Verification part, in the profile-verification package.
 *
 * Talks to the Sunbird RC identity service: health, DID resolve and generate, and sign.
 * Every call has a timeout and is tried once; callers own retries. Methods never throw.
 *
 * @module @aggregator-dpg/profile-verification/sunbird-rc
 */

import {
  UpstreamError,
  ValidationError,
  errorMessage,
} from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';
import { stripTrailingSlashes } from '@aggregator-dpg/shared-primitives/url';

import {
  CredentialServiceVerificationBase,
  DidDocumentSchema,
  SignedPayloadSchema,
  VERIFICATION_VOCAB,
  type CredentialServiceErrorCode,
  type DidDocument,
  type IssuerRegistration,
  type SignedPayload,
} from './interface.js';

/** Characters an org id may have; a `:` would break the `did.json` address. */
const ORG_ID_PATTERN = /^[A-Za-z0-9._-]+$/;

/** The smallest payload Sunbird RC signs; used to prove a DID's key exists. */
const KEY_CHECK_PAYLOAD = { '@context': [{ '@vocab': VERIFICATION_VOCAB }], check: true };

/** Settings of {@link SunbirdRcCredentialService}. */
export interface SunbirdRcConfig {
  /** Base URL of the identity service, e.g. `http://identity:3332`. */
  baseUrl: string;
  /** Host (and port) of the identity service's `WEB_DID_BASE_URL`, e.g. `localhost:3332`. */
  didHost: string;
  timeoutMs: number;
  fetchImpl?: typeof fetch;
}

export class SunbirdRcCredentialService extends CredentialServiceVerificationBase {
  private readonly baseUrl: string;
  private readonly didHostSegment: string;
  private readonly timeoutMs: number;
  private readonly fetchImpl: typeof fetch;

  constructor(config: SunbirdRcConfig) {
    super();
    this.baseUrl = stripTrailingSlashes(config.baseUrl);
    this.didHostSegment = config.didHost.replace(':', '%3A');
    this.timeoutMs = config.timeoutMs;
    this.fetchImpl = config.fetchImpl ?? fetch;
  }

  override issuerDid(orgId: string): Result<string, BaseError> {
    if (!ORG_ID_PATTERN.test(orgId)) {
      return err(
        new ValidationError('organisation id cannot be used in a DID', {
          code: 'ISSUER_ID_INVALID' satisfies CredentialServiceErrorCode,
        }),
      );
    }
    return ok(`did:web:${this.didHostSegment}:${orgId}`);
  }

  override async registerIssuer(orgId: string): Promise<Result<IssuerRegistration, BaseError>> {
    const did = this.issuerDid(orgId);
    if (!did.success) return did;

    const health = await this.checkHealth();
    if (!health.success) return health;

    const ensured = await this.ensureDid(did.value, orgId);
    if (!ensured.success) return ensured;
    const created = ensured.value;

    const check = await this.signRecord(did.value, KEY_CHECK_PAYLOAD);
    if (!check.success) {
      if (check.error.code !== 'SIGNING_FAILED') return check;
      return err(
        new UpstreamError('DID exists but its key cannot sign', {
          code: 'ISSUER_KEY_MISSING' satisfies CredentialServiceErrorCode,
          details: { did: did.value, created },
        }),
      );
    }
    return ok({ did: did.value, created });
  }

  /** Fails unless Sunbird RC answers its health check with 200. */
  private async checkHealth(): Promise<Result<void, BaseError>> {
    const health = await this.request('GET', '/health');
    if (!health.success) return health;
    if (health.value.status === 200) return ok(undefined);
    return err(
      new UpstreamError(`sunbird-rc health returned ${health.value.status}`, {
        code: 'CREDENTIAL_SERVICE_UNHEALTHY' satisfies CredentialServiceErrorCode,
        details: { status: health.value.status },
      }),
    );
  }

  /**
   * Makes sure the organisation's DID exists, generating it when missing.
   *
   * @returns Whether this call created the DID; a DID another caller created at the same time counts as existing.
   */
  private async ensureDid(did: string, orgId: string): Promise<Result<boolean, BaseError>> {
    const existing = await this.resolveIssuer(did);
    if (!existing.success) return existing;
    if (existing.value !== null) return ok(false);

    const generated = await this.request('POST', '/did/generate', {
      content: [{ method: 'web', id: did, alsoKnownAs: [`bluedots-org:${orgId}`], services: [] }],
    });
    if (!generated.success) return generated;
    if (isSuccess(generated.value.status)) return ok(true);

    const again = await this.resolveIssuer(did);
    if (!again.success) return again;
    if (again.value === null) return err(unavailable('did generate', generated.value.status));
    return ok(false);
  }

  override async resolveIssuer(did: string): Promise<Result<DidDocument | null, BaseError>> {
    const res = await this.request('GET', `/did/resolve/${encodeURIComponent(did)}`);
    if (!res.success) return res;
    if (res.value.status === 404) return ok(null);
    if (res.value.status === 500 && messageOf(res.value.body).includes('from web')) {
      return err(
        new UpstreamError('sunbird-rc WEB_DID_BASE_URL does not match SUNBIRD_RC_DID_HOST', {
          code: 'CREDENTIAL_SERVICE_MISCONFIGURED' satisfies CredentialServiceErrorCode,
          details: { status: 500 },
        }),
      );
    }
    if (res.value.status !== 200) return err(unavailable('did resolve', res.value.status));
    const body = Array.isArray(res.value.body) ? res.value.body[0] : res.value.body;
    const parsed = DidDocumentSchema.safeParse(body);
    if (!parsed.success) return err(unavailable('did resolve', res.value.status));
    return ok(parsed.data);
  }

  override async signRecord(
    did: string,
    record: Record<string, unknown>,
  ): Promise<Result<SignedPayload, BaseError>> {
    const res = await this.request('POST', '/utils/sign', { DID: did, payload: record });
    if (!res.success) return res;
    const { status, body } = res.value;
    if (status === 404) {
      return err(
        new UpstreamError('sunbird-rc has no DID with that id', {
          code: 'SIGNER_NOT_FOUND' satisfies CredentialServiceErrorCode,
          details: { status },
        }),
      );
    }
    if (status === 500) {
      return err(
        new UpstreamError('sunbird-rc could not sign the document', {
          code: 'SIGNING_FAILED' satisfies CredentialServiceErrorCode,
          details: { status },
        }),
      );
    }
    if (status >= 400 && status < 500) return err(signRejected(status));
    if (!isSuccess(status)) return err(unavailable('sign', status));
    const parsed = SignedPayloadSchema.safeParse(body);
    if (!parsed.success) return err(unavailable('sign', status));
    if (!parsed.data.proof.verificationMethod.startsWith(`${did}#`))
      return err(signRejected(status));
    return ok(parsed.data);
  }

  /** Sends one request with the timeout; a body that is not JSON reads as `null`. */
  private async request(
    method: 'GET' | 'POST',
    path: string,
    body?: unknown,
  ): Promise<Result<{ status: number; body: unknown }, BaseError>> {
    try {
      const res = await this.fetchImpl(`${this.baseUrl}${path}`, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(body === undefined ? {} : { body: JSON.stringify(body) }),
        signal: AbortSignal.timeout(this.timeoutMs),
      });
      const text = await res.text();
      return ok({ status: res.status, body: parseJson(text) });
    } catch (e) {
      return err(
        new UpstreamError(`sunbird-rc ${method} ${path} failed: ${errorMessage(e)}`, {
          code: 'CREDENTIAL_SERVICE_UNAVAILABLE' satisfies CredentialServiceErrorCode,
          cause: e,
        }),
      );
    }
  }
}

function unavailable(operation: string, status: number): UpstreamError {
  return new UpstreamError(`sunbird-rc ${operation} returned ${status}`, {
    code: 'CREDENTIAL_SERVICE_UNAVAILABLE' satisfies CredentialServiceErrorCode,
    details: { status },
  });
}

function signRejected(status: number): UpstreamError {
  return new UpstreamError(`sunbird-rc refused the sign request (${status})`, {
    code: 'SIGN_REJECTED' satisfies CredentialServiceErrorCode,
    details: { status },
  });
}

function messageOf(body: unknown): string {
  if (typeof body !== 'object' || body === null || !('message' in body)) return '';
  return typeof body.message === 'string' ? body.message : '';
}

function isSuccess(status: number): boolean {
  return status >= 200 && status < 300;
}

function parseJson(text: string): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
