/**
 * Credential-Service contract for profile verification, in the profile-verification package.
 *
 * aggregator-dpg reaches a credential service (Sunbird RC in v1) only through
 * these classes. The Verification part is built; the VC part is declared only.
 *
 * @module @aggregator-dpg/profile-verification/interface
 */

import { z } from 'zod';
import type { BaseError } from '@aggregator-dpg/shared-primitives/errors';
import type { Result } from '@aggregator-dpg/shared-primitives/result';

/** Credential services a deployment can pick. */
export const CREDENTIAL_SERVICES = ['sunbird-rc'] as const;
export type CredentialServiceName = (typeof CREDENTIAL_SERVICES)[number];

/** The `type` of every v1 verification record. */
export const VERIFICATION_RECORD_TYPE = 'BlueDotsVerification';

/** Inline vocabulary every signed payload carries; Sunbird RC refuses terms it cannot resolve. */
export const VERIFICATION_VOCAB = 'https://bluedotseconomy.org/ns/verification#';

/** One verified field: its keyed hash and whether it was required at the time. */
export const AttributeHashSchema = z.object({
  hash: z.string().min(1),
  required: z.boolean(),
});
export type AttributeHash = z.infer<typeof AttributeHashSchema>;

/** A verification record before signing. */
export const VerificationRecordSchema = z.object({
  '@context': z.array(z.unknown()).min(1),
  id: z.string().startsWith('urn:uuid:'),
  type: z.literal(VERIFICATION_RECORD_TYPE),
  issuer: z.object({ id: z.string().min(1), name: z.string().min(1) }),
  organisationId: z.string().min(1),
  profileRef: z.string().min(1),
  profileType: z.string().min(1),
  attributes: z.record(z.string(), AttributeHashSchema),
  issuedAt: z.string().min(1),
});
export type VerificationRecord = z.infer<typeof VerificationRecordSchema>;

/** A payload as the credential service returned it, with its proof. Passed on unchanged. */
export const SignedPayloadSchema = z
  .object({
    proof: z
      .object({
        type: z.string().min(1),
        verificationMethod: z.string().min(1),
        proofValue: z.string().min(1),
      })
      .loose(),
  })
  .loose();
export type SignedPayload = z.infer<typeof SignedPayloadSchema>;

/** An issuer's DID document, as far as aggregator-dpg reads it. */
export const DidDocumentSchema = z
  .object({
    id: z.string().min(1),
    verificationMethod: z.array(z.object({ id: z.string().min(1) }).loose()).default([]),
  })
  .loose();
export type DidDocument = z.infer<typeof DidDocumentSchema>;

/** Result of {@link CredentialServiceVerificationBase.registerIssuer}. */
export interface IssuerRegistration {
  did: string;
  /** True when this call created the DID, false when it already existed. */
  created: boolean;
}

/**
 * Error codes the credential service returns.
 *
 * - `ISSUER_ID_INVALID`: the org id has a character a DID cannot carry.
 * - `CREDENTIAL_SERVICE_UNHEALTHY`: the health check failed; nothing was created.
 * - `ISSUER_KEY_MISSING`: the DID exists but cannot sign; needs a manual fix.
 * - `SIGNER_NOT_FOUND`: no DID with that id. Not retryable.
 * - `SIGN_REJECTED`: the service refused the request, or signed with another DID. Not retryable.
 * - `SIGNING_FAILED`: signing failed on the service side. Retryable.
 * - `CREDENTIAL_SERVICE_MISCONFIGURED`: the DID host does not match the service's own; fails for every org.
 * - `CREDENTIAL_SERVICE_UNAVAILABLE`: timeout, transport error or an unexpected reply. Retryable.
 */
export type CredentialServiceErrorCode =
  | 'ISSUER_ID_INVALID'
  | 'CREDENTIAL_SERVICE_UNHEALTHY'
  | 'ISSUER_KEY_MISSING'
  | 'SIGNER_NOT_FOUND'
  | 'SIGN_REJECTED'
  | 'SIGNING_FAILED'
  | 'CREDENTIAL_SERVICE_MISCONFIGURED'
  | 'CREDENTIAL_SERVICE_UNAVAILABLE';

/** Codes a caller may retry. */
export const RETRYABLE_CREDENTIAL_ERRORS: ReadonlySet<string> = new Set<CredentialServiceErrorCode>(
  ['SIGNING_FAILED', 'CREDENTIAL_SERVICE_UNAVAILABLE'],
);

/**
 * The Verification part of the Credential-Service interface.
 *
 * Implementations: `SunbirdRcCredentialService` (`./sunbird-rc`), `CredentialServiceFake` (`./testing`).
 */
export abstract class CredentialServiceVerificationBase {
  /**
   * Returns the DID of an organisation.
   *
   * @returns err `ISSUER_ID_INVALID` when the org id has a character a DID cannot carry.
   */
  abstract issuerDid(orgId: string): Result<string, BaseError>;

  /**
   * Creates the organisation's DID and key when missing, and checks the key can sign.
   *
   * Safe to repeat: an existing DID is never created again.
   */
  abstract registerIssuer(orgId: string): Promise<Result<IssuerRegistration, BaseError>>;

  /**
   * Looks up a DID document.
   *
   * @returns ok(null) when the DID does not exist.
   */
  abstract resolveIssuer(did: string): Promise<Result<DidDocument | null, BaseError>>;

  /** Signs a payload with the DID's key. */
  abstract signRecord(
    did: string,
    record: Record<string, unknown>,
  ): Promise<Result<SignedPayload, BaseError>>;
}

/** Input of {@link CredentialServiceVcBase.publishSchema}. */
export interface PublishSchemaInput {
  issuerDid: string;
  name: string;
  version: string;
  schema: Record<string, unknown>;
}

/** Input of {@link CredentialServiceVcBase.issue}. */
export interface IssueCredentialInput {
  issuerDid: string;
  schemaId: string;
  subjectId: string;
  claims: Record<string, unknown>;
  validUntil?: string;
}

/** A stored verifiable credential. */
export interface IssuedCredential {
  credentialId: string;
  credential: Record<string, unknown>;
}

/** Result of {@link CredentialServiceVcBase.verify}. */
export interface CredentialCheck {
  valid: boolean;
  status: 'active' | 'revoked' | 'expired' | 'unknown';
}

/** A wallet offer link and its QR payload. */
export interface WalletOffer {
  offerUri: string;
}

/** A pending presentation request. */
export interface PresentationRequest {
  requestId: string;
  requestUri: string;
}

/** Outcome of a presentation request. */
export interface PresentationResult {
  status: 'pending' | 'verified' | 'rejected';
  credential: Record<string, unknown> | null;
}

/** The VC part of the Credential-Service interface. Declared for v2; no v1 adapter implements it. */
export abstract class CredentialServiceVcBase extends CredentialServiceVerificationBase {
  /** Registers a credential type. */
  abstract publishSchema(
    input: PublishSchemaInput,
  ): Promise<Result<{ schemaId: string }, BaseError>>;

  /** Signs and stores a VC. */
  abstract issue(input: IssueCredentialInput): Promise<Result<IssuedCredential, BaseError>>;

  /** Fetches a stored VC. */
  abstract getCredential(credentialId: string): Promise<Result<IssuedCredential | null, BaseError>>;

  /** Checks a VC's signature, expiry and status. */
  abstract verify(credentialId: string): Promise<Result<CredentialCheck, BaseError>>;

  /** Revokes a VC. */
  abstract revoke(credentialId: string): Promise<Result<void, BaseError>>;

  /** Makes an OpenID4VCI offer for a VC. */
  abstract createWalletOffer(credentialId: string): Promise<Result<WalletOffer, BaseError>>;

  /** Asks a wallet for a VC of a type (OpenID4VP). */
  abstract requestPresentation(schemaId: string): Promise<Result<PresentationRequest, BaseError>>;

  /** Reads the outcome of a presentation request. */
  abstract verifyPresentation(requestId: string): Promise<Result<PresentationResult, BaseError>>;
}
