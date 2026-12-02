/**
 * Authentication for the api app's campaign routes, and the system gate for the non-PII dump route.
 *
 * Org-scoped `/v1/campaign/*` routes accept only tokens from the campaign-manager
 * client(s) (`CAMPAIGN_MANAGER_ALLOWED_AZP`, default `campaign-manager`). Other
 * routes reject those tokens. The caller's Signals org id is the
 * `signalstack_org_id` claim.
 *
 * The same client also issues the system (client credentials) token for the
 * dump route. `requireCampaignCaller` rejects the system username;
 * `requireCampaignSystemAuth` requires it.
 *
 * @module @aggregator-dpg/api
 */
import type { FastifyRequest } from 'fastify';
import { NOT_THROUGH_ROOT } from '@aggregator-dpg/rbac';
import {
  authenticateAny,
  authenticateUserOrSubject,
  type AnyAuthContext,
  type AuthContext,
} from '../services/auth/access-token.js';
import { config, campaignDumpServiceAccount, campaignManagerAllowedAzp } from '../config.js';
import { httpError, type HttpError } from '../errors/http-error.js';
import { callerFromAuth, recordRouteCaller } from '../services/authz/index.js';
import type { RouteAccess } from '../services/authz/route-access.js';
import { getActorResolver, networkRootOrgId } from '../services/auth/actor/index.js';
import { logger } from '../logger.js';

/** A campaign caller: a coordinator, or the network admin. */
export type CampaignCaller = {
  userId: string;
  signalstackOrgId: string;
  subject: string;
  azp?: string;
} & (
  | { scope: 'aggregator'; email?: string }
  /** `orgId` is the root organisation, stamped on the job. */
  | { scope: 'network'; orgId: string; email: string }
);

/**
 * Authenticates a campaign request from a coordinator or the network admin.
 *
 * @param req - The inbound request.
 * @returns The caller.
 * @throws `UNAUTHORIZED`, `FORBIDDEN`, `DB_UNAVAILABLE` or `CAMPAIGN_NOT_CONFIGURED`.
 */
export async function requireCampaignCaller(req: FastifyRequest): Promise<CampaignCaller> {
  const result = await authenticateUserOrSubject(req, { allowedAzp: campaignManagerAllowedAzp() });
  if (!result.ok) {
    throw httpError('UNAUTHORIZED', {
      detail: result.error.message,
      fields: { reason: result.error.code },
    });
  }
  if (result.kind === 'subject') return requireNetworkAdmin(req, result.context);
  const auth = await requireCoordinator(req, result.context);
  return {
    scope: 'aggregator',
    userId: auth.userId,
    signalstackOrgId: requireOrgId(auth),
    subject: auth.subject,
    ...(auth.email ? { email: auth.email } : {}),
    ...(auth.azp ? { azp: auth.azp } : {}),
  };
}

/** Accepts a coordinator token. */
async function requireCoordinator(req: FastifyRequest, auth: AuthContext): Promise<AuthContext> {
  assertNotSystemToken(auth.preferredUsername);
  await recordRouteCaller(req, callerFromAuth(auth));
  return auth;
}

/** Rejects the campaign-manager system token (same `azp`). */
function assertNotSystemToken(preferredUsername: string | undefined): void {
  if (preferredUsername === campaignDumpServiceAccount()) {
    throw httpError('FORBIDDEN', {
      detail: 'the campaign-manager system token cannot access org-scoped campaign routes',
      fields: { reason: 'SYSTEM_TOKEN_NOT_PERMITTED' },
    });
  }
}

/** Admits a token with no `user_id` only when its `sub` owns the root organisation. */
async function requireNetworkAdmin(
  req: FastifyRequest,
  auth: AnyAuthContext,
): Promise<CampaignCaller> {
  assertNotSystemToken(auth.preferredUsername);
  if (routeExposesPii(req.routeOptions?.config?.rbac)) {
    throw forbidNetworkAdmin(
      auth.subject,
      'NOT_THROUGH_ROOT',
      'a login without a user account cannot use a campaign that releases personal data',
    );
  }

  const resolved = await getActorResolver().resolve({ subject: auth.subject });
  if (!resolved.ok) {
    throw httpError('DB_UNAVAILABLE', {
      cause: resolved.error,
      fields: { sub_operation: 'actorResolver.resolve' },
    });
  }
  const actor = resolved.value;
  if (!actor) {
    throw forbidNetworkAdmin(auth.subject, 'ACCOUNT_NOT_LINKED', 'no account for this login');
  }
  if (!actor.active) {
    throw forbidNetworkAdmin(auth.subject, 'ACCOUNT_INACTIVE', 'the account is not active');
  }
  const rootOrgId = networkRootOrgId(actor);
  if (!rootOrgId) {
    throw forbidNetworkAdmin(
      auth.subject,
      'NOT_NETWORK_ADMIN',
      'the account does not own the network root organisation',
    );
  }

  const signalstackOrgId = config.SIGNALSTACK_ACTING_ORG_ID;
  if (!signalstackOrgId) {
    logger.error({
      operation: 'campaign.networkAdminAuth',
      status: 'failure',
      reason: 'SIGNALSTACK_ACTING_ORG_ID_UNSET',
      sub: auth.subject,
    });
    throw httpError('CAMPAIGN_NOT_CONFIGURED');
  }
  if (!auth.email) {
    throw forbidNetworkAdmin(auth.subject, 'RECIPIENT_UNRESOLVED', 'the token has no email claim');
  }

  return {
    scope: 'network',
    userId: actor.userId,
    orgId: rootOrgId,
    signalstackOrgId,
    email: auth.email,
    subject: auth.subject,
    ...(auth.authorizedParty ? { azp: auth.authorizedParty } : {}),
  };
}

/** Whether a route may release personal data (`NOT_THROUGH_ROOT`); `true` when undeclared. */
function routeExposesPii(decl: RouteAccess | undefined): boolean {
  if (decl && 'capability' in decl) return NOT_THROUGH_ROOT.includes(decl.capability);
  if (decl && 'anyCapability' in decl) {
    return decl.anyCapability.some((capability) => NOT_THROUGH_ROOT.includes(capability));
  }
  return true;
}

/**
 * Checks at startup that network-admin campaigns can run.
 *
 * @throws {Error} If `SIGNALSTACK_ACTING_ORG_ID` is not set.
 */
export function assertNetworkCampaignConfig(): void {
  if (!config.SIGNALSTACK_ACTING_ORG_ID) {
    throw new Error('SIGNALSTACK_ACTING_ORG_ID is not set: network admin campaigns cannot run');
  }
}

/** Logs a refused network-admin request and builds its 403. */
function forbidNetworkAdmin(subject: string, reason: string, detail: string): HttpError {
  logger.warn({ operation: 'campaign.networkAdminAuth', status: 'failure', reason, sub: subject });
  return httpError('FORBIDDEN', { detail, fields: { reason } });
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

/** Identity of a verified campaign-manager system caller, for audit logging. */
export interface CampaignSystemContext {
  /** Token `sub` — the service-account user id. */
  subject: string;
  /** Token `azp` — the client that requested the token. */
  azp: string | undefined;
  /** Token `preferred_username` — the matched service-account username. */
  username: string;
}

/** Outcome of {@link requireCampaignSystemAuth}; returned so the route can log denials. */
export type CampaignSystemAuthResult =
  { ok: true; context: CampaignSystemContext } | { ok: false; error: HttpError; subject?: string };

/**
 * Authenticates the campaign manager's system token for the dump route, by exact
 * `preferred_username` match.
 *
 * @param req - The inbound request carrying the Bearer token.
 * @returns The verified context, or the error to throw and the subject when known.
 *   The error is 401 for a missing or invalid token, 403 for the wrong client or account.
 */
export async function requireCampaignSystemAuth(
  req: FastifyRequest,
): Promise<CampaignSystemAuthResult> {
  const result = await authenticateAny(req, { allowedAzp: campaignManagerAllowedAzp() });
  if (!result.ok) {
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
