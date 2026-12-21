/**
 * Shared authentication for the campaign routes (#579), and the reverse-
 * scoped system gate for the whole-network non-PII dump route (#692).
 *
 * Every org-scoped `/v1/campaign/*` route authenticates the same way: a
 * Keycloak Bearer token scoped to the campaign-manager client(s) via the
 * `CAMPAIGN_MANAGER_ALLOWED_AZP` override (default `campaign-manager`). A
 * portal/api/bff token is rejected here, and a campaign-manager token is in
 * turn rejected by every other route (default-deny both ways). The caller's
 * Signals org id is the token's `signalstack_org_id` claim.
 *
 * The `campaign-manager` client also serves the SYSTEM caller (client
 * credentials grant) that the non-PII dump route requires. That token shares
 * the same `azp` as a coordinator token on this client, so `requireCampaignAuth`
 * (the org-scoped gate) and `requireCampaignSystemAuth` (the system gate) are
 * each other's mirror image: `requireCampaignAuth` explicitly rejects the
 * system username, and `requireCampaignSystemAuth` requires it exactly.
 *
 * `requireCampaignCaller` (#1269) also admits the network admin: a
 * campaign-manager login with no `aggregator_id` that holds the
 * `network_admin` realm role. Their campaigns reach the whole network.
 *
 * @module @aggregator-dpg/api
 */
import type { FastifyRequest } from 'fastify';
import {
  authenticate,
  authenticateAny,
  type AnyAuthContext,
  type AuthContext,
} from '../services/auth/access-token.js';
import {
  campaignDumpServiceAccount,
  campaignManagerAllowedAzp,
  campaignNetworkActingOrgId,
  campaignNetworkAggregatorId,
} from '../config.js';
import { httpError, type HttpError } from '../errors/http-error.js';
import { logger } from '../logger.js';
import { NETWORK_ADMIN_REALM_ROLE } from '../services/network-admin.js';

/**
 * Authenticates a campaign request and returns the auth context, or throws the
 * catalogue error (401/403).
 *
 * @param req - The inbound request carrying the Bearer token.
 * @returns The verified {@link AuthContext}.
 * @throws The `UNAUTHORIZED`/`FORBIDDEN` http error when auth fails, including
 *   `FORBIDDEN` when the token is the campaign-manager SYSTEM (client
 *   credentials) token — that token is scoped to the whole-network dump route
 *   only, never to an org-scoped PII route.
 */
export async function requireCampaignAuth(req: FastifyRequest): Promise<AuthContext> {
  const result = await authenticate(req, { allowedAzp: campaignManagerAllowedAzp() });
  if (!result.ok) {
    const code = result.error.code === 'MISSING_AGGREGATOR_ID' ? 'FORBIDDEN' : 'UNAUTHORIZED';
    throw httpError(code, { detail: result.error.message, fields: { reason: result.error.code } });
  }
  // Reverse direction of the #692 split: the campaign-manager SYSTEM token
  // shares this client's `azp`, so it must be rejected explicitly here. A
  // correctly-provisioned service account already fails above for want of an
  // `aggregator_id`; this closes the misprovisioned case, where stray user
  // attributes would otherwise let a whole-network credential reach org-scoped
  // PII. Keeps the guarantee in this repo's tests rather than in realm state.
  if (result.context.preferredUsername === campaignDumpServiceAccount()) {
    throw httpError('FORBIDDEN', {
      detail: 'the campaign-manager system token cannot access org-scoped campaign routes',
      fields: { reason: 'SYSTEM_TOKEN_NOT_PERMITTED' },
    });
  }
  return result.context;
}

/**
 * Resolves the caller's Signals org id from the auth context, or throws 403.
 *
 * @param auth - The verified auth context.
 * @returns The non-empty `signalstack_org_id`.
 * @throws `FORBIDDEN` when the token carries no `signalstack_org_id` claim.
 */
export function requireOrgId(auth: AuthContext): string {
  if (!auth.signalstackOrgId) {
    throw httpError('FORBIDDEN', {
      detail: 'token has no signalstack_org_id claim',
      fields: { reason: 'MISSING_SIGNALSTACK_ORG' },
    });
  }
  return auth.signalstackOrgId;
}

/**
 * Who is calling a campaign route.
 *
 * `aggregator`: a coordinator, scoped to their own organisation's participants.
 * `network`: a network admin, acting as the network's Signals org so the
 * campaign reaches every participant; jobs are filed under the configured
 * network aggregator record. Every network admin shares that org, so they
 * see each other's jobs.
 */
export interface CampaignCaller {
  scope: 'aggregator' | 'network';
  /** Token `sub`. */
  userId: string;
  /** The aggregator the job is filed under. */
  aggregatorId: string;
  /** The Signals org the job acts as. */
  signalstackOrgId: string;
  /** Token `email`; always present for a network caller. */
  email?: string;
  /** Token `azp`, recorded as the audit log's actor client. */
  azp?: string;
}

/**
 * Authenticates a campaign request from a coordinator or the network admin.
 *
 * A token with an `aggregator_id` takes the coordinator path, unchanged from
 * {@link requireCampaignAuth}. A campaign-manager token without one is
 * accepted only as the network admin.
 *
 * @param req - The inbound request carrying the Bearer token.
 * @param opts.releasesPersonalData - True for a route that hands personal data
 *   to the caller (export). The network admin is refused there, as on develop.
 * @returns The caller.
 * @throws `UNAUTHORIZED`/`FORBIDDEN` when the caller is not allowed, and
 *   `CAMPAIGN_NOT_CONFIGURED` when network campaigns are not set up.
 */
export async function requireCampaignCaller(
  req: FastifyRequest,
  opts: { releasesPersonalData: boolean },
): Promise<CampaignCaller> {
  const any = await authenticateAny(req, { allowedAzp: campaignManagerAllowedAzp() });
  if (any.ok && !any.context.isUser) {
    return requireNetworkAdmin(any.context, opts.releasesPersonalData);
  }
  const auth = await requireCampaignAuth(req);
  return {
    scope: 'aggregator',
    userId: auth.userId,
    aggregatorId: auth.aggregatorId,
    signalstackOrgId: requireOrgId(auth),
    ...(auth.email ? { email: auth.email } : {}),
    ...(auth.azp ? { azp: auth.azp } : {}),
  };
}

/**
 * Admits a token with no `aggregator_id` only as the network admin.
 *
 * @param auth - The verified token.
 * @param releasesPersonalData - Whether the route hands personal data to the caller.
 * @returns The network caller.
 * @throws `FORBIDDEN` with the refusal reason, or `CAMPAIGN_NOT_CONFIGURED`.
 */
function requireNetworkAdmin(auth: AnyAuthContext, releasesPersonalData: boolean): CampaignCaller {
  if (auth.preferredUsername === campaignDumpServiceAccount()) {
    throw forbidNetworkAdmin(
      auth.subject,
      'SYSTEM_TOKEN_NOT_PERMITTED',
      'the campaign-manager system token cannot access org-scoped campaign routes',
    );
  }
  if (!auth.realmRoles.includes(NETWORK_ADMIN_REALM_ROLE)) {
    throw forbidNetworkAdmin(
      auth.subject,
      'NOT_NETWORK_ADMIN',
      'the login has no aggregator and is not the network admin',
    );
  }
  if (releasesPersonalData) {
    throw forbidNetworkAdmin(
      auth.subject,
      'NOT_THROUGH_ROOT',
      'the network admin cannot use a campaign that releases personal data',
    );
  }
  if (!auth.email) {
    throw forbidNetworkAdmin(auth.subject, 'RECIPIENT_UNRESOLVED', 'the token has no email claim');
  }
  const aggregatorId = campaignNetworkAggregatorId();
  const signalstackOrgId = campaignNetworkActingOrgId();
  if (!aggregatorId || !signalstackOrgId) {
    logger.error({
      operation: 'campaign.networkAdminAuth',
      status: 'failure',
      reason: 'NETWORK_CAMPAIGN_NOT_CONFIGURED',
      sub: auth.subject,
    });
    throw httpError('CAMPAIGN_NOT_CONFIGURED');
  }
  return {
    scope: 'network',
    userId: auth.subject,
    aggregatorId,
    signalstackOrgId,
    email: auth.email,
    ...(auth.authorizedParty ? { azp: auth.authorizedParty } : {}),
  };
}

/**
 * Logs a refused network-admin request and builds its 403.
 *
 * @param sub - Token `sub` (no personal data).
 * @param reason - The `fields.reason` code.
 * @param detail - Human-readable detail.
 * @returns The `FORBIDDEN` error to throw.
 */
function forbidNetworkAdmin(sub: string, reason: string, detail: string): HttpError {
  logger.warn({ operation: 'campaign.networkAdminAuth', status: 'failure', reason, sub });
  return httpError('FORBIDDEN', { detail, fields: { reason } });
}

/** Identity of a verified campaign-manager system caller, for audit logging. */
export interface CampaignSystemContext {
  /** Token `sub` — the service-account user id. */
  subject: string;
  /** Token `azp` — the client that requested the token. */
  azp: string | undefined;
  /** Token `preferred_username` — the matched service-account username. */
  username: string;
}

/**
 * Outcome of {@link requireCampaignSystemAuth}.
 *
 * A discriminated result rather than throw-only: the identity check IS this
 * route's only control, so a denial is as audit-worthy as a success, and the
 * caller needs the verified `subject` (when one was resolved) to log it
 * before deciding what to throw. `subject` is present only when a token was
 * successfully verified but failed the username match (`NOT_SYSTEM_CLIENT`)
 * — a missing/unverifiable/wrong-`azp` token never reaches a `sub` claim.
 */
export type CampaignSystemAuthResult =
  { ok: true; context: CampaignSystemContext } | { ok: false; error: HttpError; subject?: string };

/**
 * Authenticates the campaign-manager SYSTEM caller for the whole-network
 * non-PII dump route (#692).
 *
 * Unlike {@link requireCampaignAuth} this accepts a token with no
 * `aggregator_id` and no `signalstack_org_id`, because the caller is the
 * campaign manager's own service account rather than a coordinator at an
 * aggregator. That route has no org scoping, so this identity check is its only
 * control, and it is deliberately a POSITIVE match on `preferred_username`
 * rather than an inference from an absent claim: `aggregator_id` is a Keycloak
 * user attribute, so a misprovisioned service account can carry one, and the
 * endpoint's safety must not depend on realm state this repo cannot test.
 *
 * Returns a {@link CampaignSystemAuthResult} rather than throwing, so the
 * route can emit its audit-log line — with the verified subject, when one
 * is known — before raising the `UNAUTHORIZED`/`FORBIDDEN` error itself.
 *
 * @param req - The inbound request carrying the Bearer token.
 * @returns The verified context on success; on failure, the http error to
 *   throw (`UNAUTHORIZED` when the token is absent/unverifiable, `FORBIDDEN`
 *   when its `azp` is not allow-listed or it is not the expected service
 *   account) plus the subject, when the token was itself valid.
 */
export async function requireCampaignSystemAuth(
  req: FastifyRequest,
): Promise<CampaignSystemAuthResult> {
  const result = await authenticateAny(req, { allowedAzp: campaignManagerAllowedAzp() });
  if (!result.ok) {
    // A wrong-client token is a 403 (the credential is valid, the client is not
    // permitted here); a missing or unverifiable token is a 401. Neither case
    // reaches a verified `sub`, so no subject is available to report.
    const isAzp = result.error.code === 'AZP_NOT_ALLOWED';
    return {
      ok: false,
      error: httpError(isAzp ? 'FORBIDDEN' : 'UNAUTHORIZED', {
        detail: result.error.message,
        fields: { reason: result.error.code },
      }),
    };
  }
  const expected = campaignDumpServiceAccount();
  if (result.context.preferredUsername !== expected) {
    return {
      ok: false,
      subject: result.context.subject,
      error: httpError('FORBIDDEN', {
        detail: 'this route requires the campaign-manager system (client_credentials) token',
        fields: { reason: 'NOT_SYSTEM_CLIENT' },
      }),
    };
  }
  return {
    ok: true,
    context: {
      subject: result.context.subject,
      azp: result.context.authorizedParty,
      username: result.context.preferredUsername,
    },
  };
}
