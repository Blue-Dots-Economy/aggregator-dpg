/**
 * Error code catalogue for the api app.
 *
 * Each failure has one entry. Routes throw `httpError(ERR.<KEY>)` and the
 * global error handler renders the envelope.
 *
 * Fields per code:
 *   - `code`     machine identifier surfaced in API response and logs
 *   - `status`   HTTP status the handler returns
 *   - `title`    short human-readable headline shown in the UI
 *   - `detail`   fuller user-facing sentence shown in API response body
 *   - `hint`     internal/dev-facing context for debugging — logs only
 *   - `docs`     optional link to runbook or self-service page
 */

export interface ErrorCatalogueEntry {
  readonly code: string;
  readonly status: number;
  readonly title: string;
  readonly detail: string;
  readonly hint: string;
  readonly docs?: string;
}

import { SUPPORTED_PLACEHOLDERS } from '@aggregator-dpg/campaign-template';

/** The supported placeholders, rendered as `{{token}}` for error hints. */
const PLACEHOLDER_LIST = SUPPORTED_PLACEHOLDERS.map((token) => `{{${token}}}`).join(', ');

export const ERR = {
  // ── Generic ─────────────────────────────────────────────────────────────
  INTERNAL: {
    code: 'INTERNAL',
    status: 500,
    title: 'Something went wrong',
    detail: 'The server hit an unexpected error. Please try again.',
    hint: 'Unhandled exception reached the global error handler. Check stack.',
  },
  CONSENT_WRITE_FAILED: {
    code: 'CONSENT_WRITE_FAILED',
    status: 500,
    title: 'Could not record consent',
    detail:
      'Your consent could not be recorded, so the registration was not completed. Please try again.',
    hint: 'The consent-ledger write failed and the registration was rolled back (fail-closed). Check consent config + DB.',
  },
  SCHEMA_VALIDATION: {
    code: 'SCHEMA_VALIDATION',
    status: 400,
    title: 'Invalid input',
    detail: 'One or more fields failed validation.',
    hint: 'Zod or Ajv rejected the request body. See response.error.fields for offending paths.',
  },
  EXPORT_ENQUEUE_FAILED: {
    code: 'EXPORT_ENQUEUE_FAILED',
    status: 503,
    title: 'Export could not be queued',
    detail: 'The export request could not be queued for processing. Please retry shortly.',
    hint: 'The BullMQ enqueue failed — most likely Redis is unreachable. Check REDIS_URL and the queue Redis. (Downstream export config — network-admin email, Signals creds — lives on the worker and is not preflighted here.)',
  },
  EMAIL_ENQUEUE_FAILED: {
    code: 'EMAIL_ENQUEUE_FAILED',
    status: 503,
    title: 'Email could not be queued',
    detail: 'The campaign email request could not be queued for processing. Please retry shortly.',
    hint: 'The BullMQ enqueue failed — most likely Redis is unreachable. Check REDIS_URL and the queue Redis. (Mailer + Signals creds live on the worker and are not preflighted here.)',
  },
  UNKNOWN_PLACEHOLDER: {
    code: 'UNKNOWN_PLACEHOLDER',
    status: 400,
    title: 'Unknown template placeholder',
    detail: 'The subject or body contains a placeholder that is not supported.',
    hint: `Only the fixed set is allowed: ${PLACEHOLDER_LIST}. See response.error.fields.unknown for the offending tokens.`,
  },
  CAMPAIGN_TOO_MANY_ITEMS: {
    code: 'CAMPAIGN_TOO_MANY_ITEMS',
    status: 400,
    title: 'Too many items',
    detail: 'The request asks for more items than a single campaign job allows.',
    hint: 'item_ids length (after de-dup) exceeded the channel cap (e.g. CAMPAIGN_EXPORT_MAX_ITEMS). Split the request or raise the cap.',
  },
  CAMPAIGN_VOICE_TOO_MANY_ITEMS: {
    code: 'CAMPAIGN_VOICE_TOO_MANY_ITEMS',
    status: 400,
    title: 'Too many items',
    detail: 'The request asks for more items than a single voice campaign job allows.',
    hint: 'item_ids length (after de-dup) exceeded CAMPAIGN_VOICE_MAX_ITEMS. Split the request or raise the cap.',
  },
  VOICE_ENQUEUE_FAILED: {
    code: 'VOICE_ENQUEUE_FAILED',
    status: 503,
    title: 'Voice campaign could not be queued',
    detail: 'The voice campaign request could not be queued for processing. Please retry shortly.',
    hint: 'The BullMQ enqueue failed — most likely Redis is unreachable. Check REDIS_URL and the queue Redis. (Raya provider config lives on the worker and is not preflighted here.)',
  },
  CAMPAIGN_RATE_LIMITED: {
    code: 'CAMPAIGN_RATE_LIMITED',
    status: 429,
    title: 'Too many requests',
    detail: 'Too many campaign requests in a short window. Please retry shortly.',
    hint: 'Ingress rate-limit tripped (per-channel CAMPAIGN_<CHANNEL>_SUBMIT_MAX per CAMPAIGN_<CHANNEL>_SUBMIT_WINDOW_SECONDS, per account). See Retry-After.',
  },
  CAMPAIGN_ACTIVE_LIMIT: {
    code: 'CAMPAIGN_ACTIVE_LIMIT',
    status: 429,
    title: 'Too many active jobs',
    detail:
      'Your account already has the maximum number of campaign jobs in progress. Wait for one to finish.',
    hint: 'Active (queued|processing) job count reached CAMPAIGN_<CHANNEL>_MAX_ACTIVE_PER_ORG for this account (campaign_job.user_id).',
  },
  CAMPAIGN_JOB_FORBIDDEN: {
    code: 'CAMPAIGN_JOB_FORBIDDEN',
    status: 403,
    title: 'Job not accessible',
    detail: 'That campaign job does not belong to your account.',
    hint: 'getJob/getJobItems is scoped to the account that created the job (campaign_job.user_id). An unknown job id, or one of another account, is a 403, not a 404.',
  },
  CAMPAIGN_NOT_CONFIGURED: {
    code: 'CAMPAIGN_NOT_CONFIGURED',
    status: 503,
    title: 'Campaigns not configured',
    detail: 'Network campaigns are not configured on this deployment.',
    hint: 'SIGNALSTACK_ACTING_ORG_ID is unset, so network-admin campaign jobs have no Signals organisation. Set it to the network_service Signals org id.',
  },
  DUMP_NOT_AVAILABLE: {
    code: 'DUMP_NOT_AVAILABLE',
    status: 404,
    title: 'Dump not available',
    detail: 'The non-PII dump has not been published yet. Please retry later.',
    hint: 'None of the expected objects is present under the configured key root. Either the signals-s3-export cron has not run in this environment yet, or CAMPAIGN_DUMP_PREFIX / CAMPAIGN_DUMP_INSTANCE_ID / CAMPAIGN_DUMP_FILES does not match what it writes. See response.error.fields.missing for the absent keys.',
  },
  DUMP_NOT_CONFIGURED: {
    code: 'DUMP_NOT_CONFIGURED',
    status: 503,
    title: 'Dump download not configured',
    detail: 'The non-PII dump download is not configured on this deployment.',
    hint: 'CAMPAIGN_DUMP_INSTANCE_ID is unset, so the key root cannot be resolved. Set it to the Signals instance this deployment serves (e.g. blue_dot_up).',
  },
  SIGNALS_BUNDLE_UNAVAILABLE: {
    code: 'SIGNALS_BUNDLE_UNAVAILABLE',
    status: 503,
    title: 'Permissions bundle unavailable',
    detail: 'The permissions bundle cannot be built right now. Please retry shortly.',
    hint: 'RBAC_MODE=off (no role catalogue to ship), the role snapshot is not loaded yet, or the organisations read failed. The log line `signalsBundle.build` names which.',
  },
  DUMP_STORAGE_UNAVAILABLE: {
    code: 'DUMP_STORAGE_UNAVAILABLE',
    status: 503,
    title: 'Storage unavailable',
    detail: 'The dump could not be read from storage. Please retry shortly.',
    hint: "An S3 HEAD or presign call failed on a transport error (not a missing object — those return 404 DUMP_NOT_AVAILABLE). Check S3_ENDPOINT / S3_PUBLIC_ENDPOINT, credentials, and bucket reachability. Two causes are NOT transient, so retrying will not clear them; the log line names which via `likely_cause`. S3_ACCESS_DENIED: the role lacks s3:ListBucket on the bucket, so a HEAD on a MISSING key returns 403 instead of 404 and an ordinary 'not published yet' cold start looks like an outage — infra/env.template requires that grant. S3_CREDENTIALS: presigning is local crypto, so a signDownloadUrl failure means missing or malformed credentials, not an S3 outage.",
  },
  CONSENT_REQUIRED: {
    code: 'CONSENT_REQUIRED',
    status: 400,
    title: 'Consent required',
    detail: 'You must accept the terms and privacy policy to continue.',
    hint: 'The registration submit did not carry consent_terms=true and consent_privacy=true. The form must send both as booleans.',
  },
  U18_REGISTRATION_REDIRECT: {
    code: 'U18_REGISTRATION_REDIRECT',
    status: 400,
    title: 'A parent or guardian creates this profile',
    detail:
      "A child's profile cannot be created here. A parent or guardian creates and manages it from their own account in the Signals app.",
    hint: "Signals rejected the push with U18_NOT_ALLOWED. The form gates minors client-side; this is the belt-and-braces mapping for a bypassed client. Signals makes a minor's profile owned by the guardian's account and refuses admin upsert of one.",
  },
  BAD_JSON: {
    code: 'BAD_JSON',
    status: 400,
    title: 'Invalid request',
    detail: 'Request body is not valid JSON.',
    hint: 'Fastify body parser threw. Check Content-Type and body bytes.',
  },

  // ── Auth ────────────────────────────────────────────────────────────────
  UNAUTHORIZED: {
    code: 'UNAUTHORIZED',
    status: 401,
    title: 'Sign-in required',
    detail: 'Your session is missing or invalid. Please sign in again.',
    hint: 'Bearer token absent, malformed, or signature/issuer/exp check failed.',
  },
  FORBIDDEN: {
    code: 'FORBIDDEN',
    status: 403,
    title: 'Access denied',
    detail: 'You do not have permission to perform this action.',
    hint: 'JWT user_id claim does not match path id, or role missing.',
  },
  NOT_APPROVED: {
    code: 'NOT_APPROVED',
    status: 403,
    title: 'Approval pending',
    detail:
      'Your aggregator account has not been approved yet. An admin must approve the registration before this action is available.',
    hint: 'JWT `decision_made` claim is missing, "pending", or "rejected". See requireApproved().',
  },
  USER_NOT_PROVISIONED: {
    code: 'USER_NOT_PROVISIONED',
    status: 403,
    title: 'Account not set up',
    detail: 'Your sign-in is not linked to an account here yet. Contact the network administrator.',
    hint: 'No user_id claim and no user_identities row for (IDP_PROVIDER, sub). The boot reconcile (root / Default owners) or org create links admins; nothing links by email.',
  },
  NOT_ORG_ADMIN: {
    code: 'NOT_ORG_ADMIN',
    status: 403,
    title: 'No active organisation',
    detail: 'Your account does not manage an active organisation.',
    hint: 'Admin account resolved by subject but owns no active org (pending, rejected or released). See services/auth/actor.',
  },
  ACTING_ACCOUNT_INVALID: {
    code: 'ACTING_ACCOUNT_INVALID',
    status: 403,
    title: 'Account not available',
    detail: 'You cannot act as this account. Switch back to your own account and try again.',
    hint: 'x-acting-account is not a guid, differs from the user_id claim, is not the coordinator linked to this login, the login holds no owner account, or the coordinator or its org is not active. See services/auth/acting.ts.',
  },
  NOT_ORG_OWNER: {
    code: 'NOT_ORG_OWNER',
    status: 403,
    title: 'Not your organisation',
    detail: 'You can add yourself only to an organisation you own.',
    hint: 'POST /v1/user/self/add: the caller is not an admin, does not own org_id, or the token subject is not linked to the caller. See services/registration/owner-self-add.ts.',
  },
  ORG_NOT_ELIGIBLE: {
    code: 'ORG_NOT_ELIGIBLE',
    status: 403,
    title: 'Organisation not available',
    detail: 'You cannot add yourself to this organisation.',
    hint: "POST /v1/user/self/add: the org is Default or not active, or the caller owns the root and the org is not the network admin's home org. See services/registration/owner-self-add.ts.",
  },
  HOME_ORG_EXISTS: {
    code: 'HOME_ORG_EXISTS',
    status: 409,
    title: 'Team already set up',
    detail: 'Your team is already set up. Manage it from My Team.',
    hint: 'POST /v1/org/home/setup: the network admin home org (slug network-admin) already exists; there is one per network.',
  },
  OWNER_PHONE_REQUIRED: {
    code: 'OWNER_PHONE_REQUIRED',
    status: 400,
    title: 'Phone number needed',
    detail: 'Add a phone number to your contact details before adding yourself to the team.',
    hint: "POST /v1/user/self/add: the owner's contact has no phone and the request sent none; a coordinator contact needs one (the OTP login key).",
  },
  ALREADY_COORDINATOR: {
    code: 'ALREADY_COORDINATOR',
    status: 409,
    title: 'Already on a team',
    detail: 'You already have a team account.',
    hint: "POST /v1/user/self/add: the owner's contact or login already has a coordinator account (active, in another org, or on another login). One coordinator account per contact.",
  },
  SELF_ADD_DISABLED: {
    code: 'SELF_ADD_DISABLED',
    status: 403,
    title: 'Not available',
    detail: 'Adding yourself to your team is not enabled on this instance.',
    hint: 'POST /v1/user/self/add: OWNER_SELF_ADD_MODE is `off` on this instance.',
  },
  SELF_ADD_UNAVAILABLE: {
    code: 'SELF_ADD_UNAVAILABLE',
    status: 503,
    title: 'Could not add you',
    detail: 'You could not be added to the team right now. Please try again.',
    hint: 'POST /v1/user/self/add: a store, Signals or the consent config failed. A pending row left behind is reactivated by the next attempt. See the user.self_add log.',
  },
  DOMAIN_NOT_SERVED: {
    code: 'DOMAIN_NOT_SERVED',
    status: 403,
    title: 'Profile type not served',
    detail:
      'Your account does not serve this profile type. You can only work with the profile types your account serves. If they were changed recently, sign out and back in.',
    hint: "The requested domain is not in the token's aggregator_type claim (empty = none). The claim changes at the next login.",
  },

  // ── Registration ────────────────────────────────────────────────────────
  NAME_INVALID_CHARACTERS: {
    code: 'NAME_INVALID_CHARACTERS',
    status: 400,
    title: 'Name has symbols we cannot accept',
    detail: 'Please remove symbols such as ( ) < > & / # from the name and try again.',
    hint: 'Keycloak refused the first or last name (error-person-name-invalid-character).',
  },
  USER_EXISTS: {
    code: 'USER_EXISTS',
    status: 409,
    title: 'Email already in use',
    detail:
      'This email is already registered. Please use a different email, or sign in if it’s yours.',
    hint: 'Pre-check at idp.findByEmail returned non-null. Stale or duplicate KC user.',
  },
  PHONE_EXISTS: {
    code: 'PHONE_EXISTS',
    status: 409,
    title: 'Phone already in use',
    detail:
      'This mobile number is already registered. Please use a different number, or sign in if it’s yours.',
    hint: 'idp.findByAttribute(phoneNumber) returned non-null. Phone is OTP login key — must be unique.',
  },
  INVALID_PHONE: {
    code: 'INVALID_PHONE',
    status: 400,
    title: 'Invalid phone number',
    detail: 'The phone number format is not recognised. Include country code, e.g. +91…',
    hint: 'parsePhone() refused it: wrong length or range for its country, a country not in PHONE_COUNTRIES, or not a mobile.',
  },

  // ── IDP (Keycloak) ──────────────────────────────────────────────────────
  IDP_UNAVAILABLE: {
    code: 'IDP_UNAVAILABLE',
    status: 503,
    title: 'Identity service unavailable',
    detail: 'The identity service is temporarily unreachable. Please try again shortly.',
    hint: 'Keycloak admin API call failed (network/timeout/5xx). Check KC pod + admin creds.',
  },

  // ── Downstream identity store (signalstack) ─────────────────────────────
  SIGNALSTACK_PUSH_FAILED: {
    code: 'SIGNALSTACK_PUSH_FAILED',
    status: 502,
    title: 'Could not register with signalstack',
    detail:
      'The participant was validated locally but could not be pushed to the signalstack identity store. Please retry; if the problem persists, contact support.',
    hint: 'signalstack-writer.onboard returned a non-2xx. See response.error.fields.code for the writer-side classification (transport, timeout, validation, etc.).',
  },

  CONSENT_VERSION_UNAVAILABLE: {
    code: 'CONSENT_VERSION_UNAVAILABLE',
    status: 503,
    title: 'Consent text not available',
    detail:
      'The current consent text could not be loaded, so the registration was not sent. Please try again later.',
    hint: 'The participant consent document (aggregator.network.consent_source) did not load or has no current_version for an accepted consent. Nothing is sent to Signals without a version.',
  },

  CONSENT_VERSION_STALE: {
    code: 'CONSENT_VERSION_STALE',
    status: 422,
    title: 'Consent text has changed',
    detail:
      'The terms changed while this form was open. Reload the page, read them again and resubmit.',
    hint: 'Signals refused the consent version as not current (CONSENT_VERSION_MISMATCH or CONSENT_VERSION_STALE). The consent document this deployment loaded is older than the one Signals checks against.',
  },

  SIGNALSTACK_ORG_NOT_REGISTERED: {
    code: 'SIGNALSTACK_ORG_NOT_REGISTERED',
    status: 503,
    title: 'Registration unavailable',
    detail: 'Registrations cannot be saved right now. Please try again later.',
    hint: 'SIGNALSTACK_BASE_URL is unset, so this API has no Signals client.',
  },

  SIGNALSTACK_PROBE_FAILED: {
    code: 'SIGNALSTACK_PROBE_FAILED',
    status: 502,
    title: 'Could not check identity with signalstack',
    detail:
      'The identity probe to signalstack failed. The lookup is idempotent; please retry. If the problem persists, contact support.',
    hint: 'signalstack-writer.probeUser returned a non-2xx (transport, timeout, or upstream error). Distinct from SIGNALSTACK_PUSH_FAILED, which is the write-mode error.',
  },

  // ── Support / contact form ──────────────────────────────────────────────────
  SUPPORT_NOT_CONFIGURED: {
    code: 'SUPPORT_NOT_CONFIGURED',
    status: 503,
    title: 'Support unavailable',
    detail: 'Support is not configured on this instance.',
    hint: 'Set SUPPORT_EMAIL to enable the contact-support form.',
  },
  SUPPORT_SEND_FAILED: {
    code: 'SUPPORT_SEND_FAILED',
    status: 502,
    title: 'Could not send support message',
    detail: 'Failed to send your message. Please try again later.',
    hint: 'The mail transport rejected or failed the send.',
  },
  // One code per reason so the form can say what to change. The handler sets `detail` to the limit or filename.
  ATTACHMENT_COUNT_EXCEEDED: {
    code: 'ATTACHMENT_COUNT_EXCEEDED',
    status: 400,
    title: 'Too many attachments',
    detail: 'Too many files were attached to this submission.',
    hint: 'Limit set by SUPPORT_ATTACHMENT_MAX_FILES.',
  },
  ATTACHMENT_TOO_LARGE: {
    code: 'ATTACHMENT_TOO_LARGE',
    status: 400,
    title: 'Attachments too large',
    detail: 'The attachments exceed the size allowed for one submission.',
    hint: 'Budget set by SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES; the route body limit is derived from it.',
  },
  PAYLOAD_TOO_LARGE: {
    code: 'PAYLOAD_TOO_LARGE',
    status: 413,
    title: 'Request too large',
    detail: 'The request body is larger than this endpoint accepts.',
    hint: "Fastify's bodyLimit rejected the body before any handler ran; on /v1/support the limit is derived from SUPPORT_ATTACHMENT_MAX_TOTAL_BYTES.",
  },
  ATTACHMENT_INVALID_ENCODING: {
    code: 'ATTACHMENT_INVALID_ENCODING',
    status: 400,
    title: 'Attachment could not be read',
    detail: 'One of the attached files was not valid base64.',
    hint: "Buffer.from(x, 'base64') ignores characters outside the alphabet, so an unvalidated payload would be mailed as a corrupt file. Checked in services/support-attachments.ts.",
  },
  ATTACHMENT_TYPE_NOT_ALLOWED: {
    code: 'ATTACHMENT_TYPE_NOT_ALLOWED',
    status: 400,
    title: 'Attachment type not accepted',
    detail: 'One of the attached files is not an accepted type.',
    hint: 'Allowlist lives in services/support-attachments.ts. It matches the client-declared contentType, so it filters honest mistakes rather than a renamed file — the mailbox must still scan attachments.',
  },

  // ── Persistence ─────────────────────────────────────────────────────────
  DB_UNAVAILABLE: {
    code: 'DB_UNAVAILABLE',
    status: 503,
    title: 'Service temporarily unavailable',
    detail: 'A backend service is offline. Please retry in a few moments.',
    hint: 'Postgres write failed (connection/constraint/timeout). Check DB pod + slug retries.',
  },
  DUPLICATE_SLUG: {
    code: 'DUPLICATE_SLUG',
    status: 503,
    title: 'Service temporarily unavailable',
    detail: 'Could not allocate a unique identifier for your organisation. Please retry.',
    hint: 'slugWithSuffix collisions exhausted SLUG_RETRIES. Increase entropy or retries.',
  },

  // ── Mail / approval token ───────────────────────────────────────────────
  TOKEN_MINT_FAILED: {
    code: 'TOKEN_MINT_FAILED',
    status: 500,
    title: 'Could not finalise registration',
    detail:
      'We saved your details but failed to issue an approval link. An admin can still process the request.',
    hint: 'mintApprovalToken() threw. Check JWT signing key + jose library.',
  },
  MAIL_FAILED: {
    code: 'MAIL_FAILED',
    status: 500,
    title: 'Email delivery failed',
    detail: 'We could not send the email. Please contact support.',
    hint: 'mailer.send returned non-ok. Check SMTP config + provider response.',
  },

  // ── Generic resource ────────────────────────────────────────────────────
  NOT_FOUND: {
    code: 'NOT_FOUND',
    status: 404,
    title: 'Not found',
    detail: 'The requested resource does not exist.',
    hint: 'Store returned null for the given id.',
  },
  CONFLICT: {
    code: 'CONFLICT',
    status: 409,
    title: 'Action not allowed',
    detail: 'The requested action conflicts with the current resource state.',
    hint: 'State-machine transition disallowed (e.g. retired → live).',
  },
  OWNER_ALREADY_REGISTERED: {
    code: 'OWNER_ALREADY_REGISTERED',
    status: 409,
    title: 'Already an organisation owner',
    detail:
      'This email or phone already belongs to an organisation owner. Ask your organisation to invite you as a user instead of registering again.',
    hint: "Coordinator submit matched an org owner's email (the owner's admin account contact; spec A4). Owner→coordinator graduation is deferred.",
  },
  ORG_SLUG_TAKEN: {
    code: 'ORG_SLUG_TAKEN',
    status: 409,
    title: 'Organisation name unavailable',
    detail:
      'An organisation with a matching name is already registered or pending. Try a different name.',
    hint: 'organisations partial-unique slug collision over non-terminal rows (spec A9).',
  },
  ORG_NAME_TAKEN: {
    code: 'ORG_NAME_TAKEN',
    status: 409,
    title: 'Organisation name unavailable',
    detail:
      'An organisation with this name is already registered or pending. Please choose a different name.',
    hint: 'organisations partial-unique name (case-insensitive) collision over non-terminal aggregator orgs.',
  },
  ORG_DEPTH_LIMIT: {
    code: 'ORG_DEPTH_LIMIT',
    status: 409,
    title: 'Too many levels',
    detail: 'The organisation cannot be placed this deep. Choose a parent higher in the tree.',
    hint: 'Store DEPTH_LIMIT: parent depth + 1 (+ subtree height on a move) exceeds organisation.hierarchy.max_depth.',
  },
  ORG_CHILD_LIMIT: {
    code: 'ORG_CHILD_LIMIT',
    status: 409,
    title: 'Parent organisation is full',
    detail:
      'The selected parent organisation cannot take more organisations. Choose another parent.',
    hint: 'Store CHILD_LIMIT: pending + active children of the parent reached organisation.hierarchy.max_children.',
  },
  ORG_TOTAL_LIMIT: {
    code: 'ORG_TOTAL_LIMIT',
    status: 409,
    title: 'Registration closed',
    detail: 'This network is not accepting new organisations right now.',
    hint: 'Store TOTAL_LIMIT: pending + active aggregator orgs (the root excluded) reached organisation.hierarchy.max_total_orgs.',
  },
  ORG_PARENT_CYCLE: {
    code: 'ORG_PARENT_CYCLE',
    status: 400,
    title: 'Invalid parent',
    detail: 'An organisation cannot be moved under itself or an organisation below it.',
    hint: 'Store PARENT_CYCLE: the requested parent is the org or one of its descendants.',
  },
  TARGET_ORG_INACTIVE: {
    code: 'TARGET_ORG_INACTIVE',
    status: 409,
    title: 'Organisation unavailable',
    detail: 'The selected organisation is not accepting users. Contact the organisation owner.',
    hint: 'Coordinator submit/approval against an org whose status != active (spec §6.2 re-validate).',
  },
  NO_PROFILE_TYPES: {
    code: 'NO_PROFILE_TYPES',
    status: 409,
    title: 'No profile types set',
    detail: "Set the coordinator's profile types before approving.",
    hint: "The coordinator's serves holds no domain id of this network. Set it with PATCH /v1/user/metadata/update/:id, then approve.",
  },

  ORG_DETAILS_READ_ONLY: {
    code: 'ORG_DETAILS_READ_ONLY',
    status: 409,
    title: 'Organisation details are read-only here',
    detail:
      "url, locations, company and GST number belong to the user's organisation and cannot be changed from the user profile.",
    hint: 'Profile PATCH carried an org-detail field (migration 0028); the org owner edits them. `fields.fields` lists the offending keys.',
  },

  // ── Coordinator invites ──────────────────────────────────────────────────
  INVITE_INVALID: {
    code: 'INVITE_INVALID',
    status: 400,
    title: 'Invalid invite',
    detail: 'This invitation link is not valid. Ask your organisation owner for a fresh invite.',
    hint: 'invite-token signature/audience/claims/role verify failed, or the invite row is missing.',
  },
  INVITE_EXPIRED: {
    code: 'INVITE_EXPIRED',
    status: 410,
    title: 'Invite expired',
    detail: 'This invitation has expired. Ask your organisation owner to send a fresh invite.',
    hint: 'invite-token exp elapsed (INVITE_TOKEN_TTL_SECONDS). Recovery is the owner re-mint path (§6).',
  },
  INVITE_ALREADY_USED: {
    code: 'INVITE_ALREADY_USED',
    status: 409,
    title: 'Invite already used',
    detail: 'This invitation has already been used. If you already registered, sign in instead.',
    hint: 'Invite row not pending (consumed/revoked/expired) or the pending→consumed CAS lost a race (§4.4.6).',
  },
  INVITE_EMAIL_MISMATCH: {
    code: 'INVITE_EMAIL_MISMATCH',
    status: 400,
    title: 'Use the invited email',
    detail: 'Register with the email address this invitation was sent to.',
    hint: 'Submitted email differs from the invite token email claim; the invited address is enforced on accept.',
  },
  EMAIL_NOT_VERIFIED: {
    code: 'EMAIL_NOT_VERIFIED',
    status: 403,
    title: 'Verify your email',
    detail: 'Sign in with the code we email you to verify your email address, then try again.',
    hint: 'Invited login has emailVerified=false: it signed in by phone, or the OTP authenticator does not mark the email verified.',
  },
  NOT_INVITED: {
    code: 'NOT_INVITED',
    status: 403,
    title: 'Nothing to activate',
    detail: 'This account was not created from an invitation, or it has already been decided.',
    hint: 'Keycloak decision_made is not "invited", or the coordinator / org row is not pending.',
  },

  // ── Bulk uploads ────────────────────────────────────────────────────────
  BULK_UPLOAD_NOT_READY: {
    code: 'BULK_UPLOAD_NOT_READY',
    status: 410,
    title: 'Errors report not ready',
    detail: 'The errors report is only available after the upload finishes processing.',
    hint: 'GET /errors.csv called before bulk_uploads.status reached completed.',
  },

  // ── Registration links (public path) ────────────────────────────────────
  LINK_NOT_LIVE: {
    code: 'LINK_NOT_LIVE',
    status: 410,
    title: 'Registration link no longer active',
    detail: 'This registration link is not accepting submissions.',
    hint: 'registration_link.status is retired or expired.',
  },
  RATE_LIMITED: {
    code: 'RATE_LIMITED',
    status: 429,
    title: 'Too many requests',
    detail: 'You have made too many requests. Please slow down and retry shortly.',
    hint: 'Per-slug+ip rate limiter on public submit; window/max in config.',
  },

  // ── Registration mode (per-link admin channel; voice / form / future) ──
  REGISTRATION_MODE_MISMATCH: {
    code: 'REGISTRATION_MODE_MISMATCH',
    status: 400,
    title: 'Registration mode mismatch',
    detail:
      'This registration link only accepts identity fields (name + phone or email + consent). It does not accept profile data.',
    hint: 'POST body to a link whose registration_mode resolves to submission_shape=account_only included item_state or unknown fields. Server rejects to prevent profile leakage into an account-only capture.',
  },
  REGISTRATION_MODE_IMMUTABLE: {
    code: 'REGISTRATION_MODE_IMMUTABLE',
    status: 400,
    title: 'Registration mode cannot be changed',
    detail:
      'The registration mode is fixed at link creation time. Create a new link to use a different mode.',
    hint: 'PATCH /v1/links/:id included registration_mode. Immutable by design — UpdateLinkBodySchema is .strict() so unknown keys 400 automatically.',
  },
  INVALID_REGISTRATION_MODE: {
    code: 'INVALID_REGISTRATION_MODE',
    status: 400,
    title: 'Invalid registration mode',
    detail: 'The selected registration mode is not declared in this network configuration.',
    hint: 'Create body referenced a mode key not present in aggregator.config.yaml registration_modes, or one this deployment withholds via AGGREGATOR_ONBOARDING_ENABLED. Surface the declared keys via fields.declared and the usable subset via fields.enabled.',
  },
  INVALID_VOICE_BOT: {
    code: 'INVALID_VOICE_BOT',
    status: 400,
    title: 'Invalid voice bot',
    detail: 'The selected voice bot is not configured for this link’s domain.',
    hint: 'Create body named a voice_bot_key that is not in aggregator.voice_bots or whose domains do not include the link domain. fields.configured lists the keys serving that domain.',
  },
  VOICE_BOT_REQUIRED: {
    code: 'VOICE_BOT_REQUIRED',
    status: 400,
    title: 'Choose a voice bot',
    detail: 'Several voice bots serve this domain and none is the default, so one must be chosen.',
    hint: 'Create body for a voice-offering mode omitted voice_bot_key, the domain has more than one bot, and default_voice_bots names none. Send voice_bot_key, or set a default for the domain.',
  },
  VOICE_BOT_UNAVAILABLE: {
    code: 'VOICE_BOT_UNAVAILABLE',
    status: 409,
    title: 'Voice registration is unavailable',
    detail:
      'This link cannot take a voice request right now. Please register with the form instead.',
    hint: 'The link mode does not offer voice, or no bot resolves for the link (removed or never configured). The public page falls back to the form.',
  },
  INVALID_CONFIG: {
    code: 'INVALID_CONFIG',
    status: 400,
    title: 'Invalid configuration',
    detail: 'The combination of fields supplied is not allowed by the API.',
    hint: 'A field combination violates a business invariant (e.g. profile fields on an account_only link). Inspect detail for the specific rule.',
  },
  RBAC_NOT_ENABLED: {
    code: 'RBAC_NOT_ENABLED',
    status: 503,
    title: 'Access control is off',
    detail: 'Access control is not enabled on this instance, so roles cannot be changed.',
    hint: 'RBAC_MODE=off: the role catalogue is not loaded. Set RBAC_MODE=log or enforce (docs/rbac/).',
  },
  ROLE_UNKNOWN: {
    code: 'ROLE_UNKNOWN',
    status: 400,
    title: 'Unknown role',
    detail: 'That role does not exist on this instance.',
    hint: 'role_key is not a key of the role table (built-in roles are seeded by migration 0031).',
  },
  ROLE_EXISTS: {
    code: 'ROLE_EXISTS',
    status: 409,
    title: 'Role already exists',
    detail: 'A role with that key already exists.',
    hint: 'Role keys are unique across built-in and custom roles.',
  },
  ROLE_BUILTIN: {
    code: 'ROLE_BUILTIN',
    status: 409,
    title: 'Built-in role',
    detail: 'Built-in roles cannot be changed or deleted here.',
    hint: 'Built-in roles are seeded by migration 0031 and changed by a new migration; create a custom role instead.',
  },
  ROLE_IN_USE: {
    code: 'ROLE_IN_USE',
    status: 409,
    title: 'Role in use',
    detail: 'This role is assigned to someone, so it cannot be deleted.',
    hint: 'Revoke its live assignments first.',
  },
  ROLE_LIMIT_REACHED: {
    code: 'ROLE_LIMIT_REACHED',
    status: 409,
    title: 'Too many custom roles',
    detail: 'This instance already has the most custom roles allowed.',
    hint: 'MAX_CUSTOM_ROLES (50); delete an unused custom role first.',
  },
  ROLE_INVALID: {
    code: 'ROLE_INVALID',
    status: 400,
    title: 'Invalid role',
    detail: 'The role breaks a role rule.',
    hint: 'See fields.issues; rules: docs/rbac/rbac-permissions-and-roles.md §4.',
  },
  ROLE_ASSIGNMENT_NOT_ALLOWED: {
    code: 'ROLE_ASSIGNMENT_NOT_ALLOWED',
    status: 409,
    title: 'Role cannot be assigned',
    detail: 'This role cannot be given to this user in this organisation.',
    hint: 'A role rule refused it; see fields.reason (base_role, not_member, self, account_type, org_type, days_exceed_max). Rules: docs/rbac/rbac-permissions-and-roles.md §4.',
  },
  DETAILS_CHANGED: {
    code: 'DETAILS_CHANGED',
    status: 409,
    title: 'Details changed',
    detail: 'This profile changed after you opened it. Review it again before verifying.',
    hint: 'review_version no longer matches, or Signals refused the record; fields.changed_fields names the fields when Signals knows them.',
  },
  PRECONDITION_REQUIRED: {
    code: 'PRECONDITION_REQUIRED',
    status: 428,
    title: 'Version required',
    detail: 'Send the version you reviewed in an If-Match header.',
    hint: 'The write needs If-Match with the strong ETag from the read (or the deprecated body field). A wildcard or weak tag does not name a version.',
  },
  PRECONDITION_FAILED: {
    code: 'PRECONDITION_FAILED',
    status: 412,
    title: 'Details changed',
    detail: 'This profile changed after you opened it. Review it again before verifying.',
    hint: 'If-Match no longer matches the current ETag, or Signals refused the record; fields.changed_fields names the fields when Signals knows them.',
  },
  NOTHING_TO_CHECK: {
    code: 'NOTHING_TO_CHECK',
    status: 409,
    title: 'Nothing to check',
    detail: 'This profile is already verified and has no new details to check.',
    hint: 'Verified profile with an empty fields_to_check_again.',
  },
  NOT_VERIFIABLE: {
    code: 'NOT_VERIFIABLE',
    status: 409,
    title: 'Cannot be verified',
    detail: 'This profile cannot be verified.',
    hint: 'Draft, paused or retired profile, or verification is off for its domain.',
  },
  MISSING_REQUIRED: {
    code: 'MISSING_REQUIRED',
    status: 422,
    title: 'Required details missing',
    detail: 'Some details required for verification are empty.',
    hint: 'fields.missing_required lists the empty required fields.',
  },
  INVALID_VERIFY_REQUEST: {
    code: 'INVALID_REQUEST',
    status: 400,
    title: 'Details cannot be saved',
    detail:
      'A detail was both ticked and unticked, or is not a verification detail of this profile.',
    hint: 'fields.fields lists the details in both lists or not shown on the verify screen.',
  },
  MISSING_VALUE: {
    code: 'MISSING_VALUE',
    status: 422,
    title: 'Detail is empty',
    detail: 'A detail you ticked has no value.',
    hint: 'fields.missing_value lists the ticked details with no value.',
  },
  IDEMPOTENCY_KEY_REUSED: {
    code: 'IDEMPOTENCY_KEY_REUSED',
    status: 422,
    title: 'Retry key already used',
    detail: 'This retry key was already used for a different request.',
    hint: 'The same Idempotency-Key came with another body; the client must send a new key per save.',
  },
  REQUEST_IN_PROGRESS: {
    code: 'REQUEST_IN_PROGRESS',
    status: 409,
    title: 'Still saving',
    detail: 'Your earlier request is still being saved. Please wait a moment.',
    hint: 'A request with the same Idempotency-Key has not finished yet.',
  },
  VERIFICATION_UNAVAILABLE: {
    code: 'VERIFICATION_UNAVAILABLE',
    status: 503,
    title: 'Verification unavailable',
    detail: "Couldn't verify right now. Please try again.",
    hint: 'Signing or attaching failed after the retry; see fields.reason and the credential-service logs.',
  },
  ISSUER_NOT_REGISTERED: {
    code: 'ISSUER_NOT_REGISTERED',
    status: 503,
    title: 'Organisation not set up for verification',
    detail:
      "This organisation isn't set up for verification yet. Ask the team to run the DID setup.",
    hint: "The credential service has no DID for the coordinator's organisation; run the create-dids script for it.",
  },
  VERIFICATION_CONFIRMATION_REQUIRED: {
    code: 'VERIFICATION_CONFIRMATION_REQUIRED',
    status: 400,
    title: 'Confirmation required',
    detail: 'You must confirm that the details in this file have been verified.',
    hint: 'bulk_upload_confirmation is mandatory for this participant type and verification_confirmed was not true.',
  },
  VERIFICATION_CONFIG_NOT_FOUND: {
    code: 'VERIFICATION_CONFIG_NOT_FOUND',
    status: 404,
    title: 'Config not found',
    detail: 'No verification config has this id.',
    hint: 'verificationConfigStore.read returned null, or update/retire answered VERIFICATION_CONFIG_NOT_FOUND.',
  },
  VERIFICATION_CONFIG_EXISTS: {
    code: 'VERIFICATION_CONFIG_EXISTS',
    status: 409,
    title: 'Config already exists',
    detail: 'This profile type and schema version already has an active config of this type.',
    hint: 'Unique index verification_configs_active_scope_uq; edit the active config or retire it first.',
  },
  VERIFICATION_CONFIG_DUPLICATE: {
    code: 'VERIFICATION_CONFIG_DUPLICATE',
    status: 409,
    title: 'Same config already exists',
    detail: 'An active config of this type already has the same content.',
    hint: 'Unique index verification_configs_active_hash_uq on (config_type, attributes_hash) of active rows.',
  },
  VERIFICATION_CONFIG_RETIRED: {
    code: 'VERIFICATION_CONFIG_RETIRED',
    status: 409,
    title: 'Config is retired',
    detail: 'A retired config cannot be changed. Create a new config instead.',
    hint: 'Update on a row with status retired; there is no un-retire.',
  },
} as const satisfies Record<string, ErrorCatalogueEntry>;

export type ErrorCode = keyof typeof ERR;
