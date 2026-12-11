/**
 * Testing fake for the Credential-Service Verification part, in the profile-verification package.
 *
 * @module @aggregator-dpg/profile-verification/testing
 */

import { UpstreamError, ValidationError } from '@aggregator-dpg/shared-primitives/errors';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import { err, ok } from '@aggregator-dpg/shared-primitives/result';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

import {
  CredentialServiceVerificationBase,
  type DidDocument,
  type IssuerRegistration,
  type SignedPayload,
} from './interface.js';

/** Host the fake builds DIDs on. */
export const FAKE_DID_HOST = 'sunbird.test';

/** In-memory credential service: DIDs in a set, signing adds a fixed proof. */
export class CredentialServiceFake extends CredentialServiceVerificationBase {
  readonly dids = new Set<string>();
  readonly signed: Array<{ did: string; record: Record<string, unknown> }> = [];
  private readonly signFailures: BaseError[] = [];
  private readonly registerFailures: BaseError[] = [];

  /**
   * Adds DIDs as if their organisations were registered.
   *
   * @param orgIds - Organisation ids.
   */
  seed(orgIds: string[]): void {
    for (const orgId of orgIds) this.dids.add(`did:web:${FAKE_DID_HOST}:${orgId}`);
  }

  /** Makes the next sign call fail with the error. */
  failNextSign(error: BaseError): void {
    this.signFailures.push(error);
  }

  /** Makes the next register call fail with the error. */
  failNextRegister(error: BaseError): void {
    this.registerFailures.push(error);
  }

  override issuerDid(orgId: string): Result<string, BaseError> {
    if (!/^[A-Za-z0-9._-]+$/.test(orgId)) {
      return err(new ValidationError('bad org id', { code: 'ISSUER_ID_INVALID' }));
    }
    return ok(`did:web:${FAKE_DID_HOST}:${orgId}`);
  }

  override async registerIssuer(orgId: string): Promise<Result<IssuerRegistration, BaseError>> {
    const failure = this.registerFailures.shift();
    if (failure) return err(failure);
    const did = this.issuerDid(orgId);
    if (!did.success) return did;
    const created = !this.dids.has(did.value);
    this.dids.add(did.value);
    return ok({ did: did.value, created });
  }

  override async resolveIssuer(did: string): Promise<Result<DidDocument | null, BaseError>> {
    if (!this.dids.has(did)) return ok(null);
    return ok({ id: did, verificationMethod: [{ id: `${did}#key-0` }] });
  }

  override async signRecord(
    did: string,
    record: Record<string, unknown>,
  ): Promise<Result<SignedPayload, BaseError>> {
    const failure = this.signFailures.shift();
    if (failure) return err(failure);
    if (!this.dids.has(did)) {
      return err(new UpstreamError('no such DID', { code: 'SIGNER_NOT_FOUND' }));
    }
    this.signed.push({ did, record });
    return ok({
      ...record,
      proof: {
        type: 'Ed25519Signature2020',
        verificationMethod: `${did}#key-0`,
        proofValue: 'zfake',
      },
    });
  }
}
