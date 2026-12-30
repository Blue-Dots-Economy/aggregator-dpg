/**
 * Event types and variable formats of the API's notification-service emails (`@aggregator-dpg/api`).
 *
 * Each builder returns the event type and variables that the aggregator
 * templates in notification-service expect. Every value is a string. A required
 * text value that would be empty is sent as {@link EMPTY_VALUE}, because
 * notification-service treats `''` as missing.
 */

import type { NotifyAttachment } from '@aggregator-dpg/notification-client';
import type { AggregatorEventType } from '@aggregator-dpg/ns-contracts/interface';
import type { InviteRole } from '../registration-invites-store/index.js';
import {
  formatAttachmentList,
  formatSubmittedAt,
  supportTypeLabel,
  type CoordinatorInviteVars,
  type CoordinatorJoinedVars,
  type InviteExistingAccountVars,
  type OrgAdminActionVars,
  type OrgJoinedVars,
  type OrgKnownAsVars,
  type SupportRequestVars,
} from '../email-templates/index.js';

/** Sent in place of an empty text value; the same mark today's support email shows. */
export const EMPTY_VALUE = '—';

/** What an email says, as a notification-service event type and its variables. */
export interface NotifyContent {
  event_type: AggregatorEventType;
  /** Never log these values. */
  variables: Record<string, string>;
}

/** A required text value, or {@link EMPTY_VALUE} when it is empty. */
function orEmpty(value: string | null | undefined): string {
  return value?.trim() ? value : EMPTY_VALUE;
}

/**
 * Formats an invite's expiry date.
 *
 * @returns E.g. `15 Sep 2026`.
 */
export function formatExpiryDate(d: Date): string {
  return new Intl.DateTimeFormat('en-GB', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
  }).format(d);
}

/**
 * Builds a coordinator or organisation invite; the `.named` variant greets the recipient by name.
 *
 * @param role - `coordinator` joins the org; `org_owner` registers a child org.
 */
export function inviteContent(role: InviteRole, v: CoordinatorInviteVars): NotifyContent {
  const base = role === 'org_owner' ? 'aggregator.invite.org' : 'aggregator.invite.coordinator';
  const variables = {
    orgName: orEmpty(v.orgName),
    inviterEmail: v.inviterEmail,
    expiresOn: v.expiresOn,
    inviteUrl: v.inviteUrl,
  };
  return v.recipientName
    ? { event_type: `${base}.named`, variables: { ...variables, recipientName: v.recipientName } }
    : { event_type: base, variables };
}

/** Builds the note to an invited address that already has an account. */
export function inviteExistingAccountContent(v: InviteExistingAccountVars): NotifyContent {
  return {
    event_type: 'aggregator.invite.existing_account',
    variables: { orgName: orEmpty(v.orgName), signInUrl: v.signInUrl },
  };
}

/** Builds the note to an owner that an invited coordinator joined; an empty name falls back to the email. */
export function coordinatorJoinedContent(v: CoordinatorJoinedVars): NotifyContent {
  return {
    event_type: 'aggregator.joined.coordinator',
    variables: {
      joinerName: orEmpty(v.joinerName.trim() ? v.joinerName : v.joinerEmail),
      joinerEmail: v.joinerEmail,
      orgName: orEmpty(v.orgName),
      consoleUrl: v.consoleUrl,
    },
  };
}

/** Builds the note to an owner that an invited organisation joined. */
export function orgJoinedContent(v: OrgJoinedVars): NotifyContent {
  return {
    event_type: 'aggregator.joined.org',
    variables: {
      orgName: orEmpty(v.orgName),
      ownerEmail: v.ownerEmail,
      parentName: orEmpty(v.parentName),
      consoleUrl: v.consoleUrl,
    },
  };
}

/** Builds the note to an owner that the network admin acted in their organisation. */
export function adminActionContent(v: OrgAdminActionVars): NotifyContent {
  return {
    event_type: 'aggregator.org.admin_action',
    variables: { orgName: orEmpty(v.orgName), action: orEmpty(v.action), consoleUrl: v.consoleUrl },
  };
}

/** Builds the note to an owner that the parent's owner changed what their organisation is known as. */
export function knownAsContent(v: OrgKnownAsVars): NotifyContent {
  return {
    event_type: 'aggregator.org.known_as',
    variables: {
      orgName: orEmpty(v.orgName),
      parentName: orEmpty(v.parentName),
      consoleUrl: v.consoleUrl,
    },
  };
}

/** Builds a contact-support request; the `.with_attachments` variant lists the files. */
export function supportRequestContent(v: SupportRequestVars & { link: string }): NotifyContent {
  const variables = {
    type: supportTypeLabel(v.type),
    name: orEmpty(v.name),
    email: orEmpty(v.email),
    phone: orEmpty(v.phone),
    details: v.details,
    reference: v.reference,
    link: v.link,
    submittedAt: formatSubmittedAt(v.submittedAt),
  };
  const attachments = v.attachments ?? [];
  return attachments.length > 0
    ? {
        event_type: 'aggregator.support.request.with_attachments',
        variables: {
          ...variables,
          attachmentCount: String(attachments.length),
          attachmentList: formatAttachmentList(attachments),
        },
      }
    : { event_type: 'aggregator.support.request', variables };
}

/** The key of a support request, the same on every retry of that request. */
export function supportIdempotencyKey(reference: string): string {
  return `aggregator:support:${reference}`;
}

/** Encodes decoded attachment files as notification-service takes them. */
export function toNotifyAttachments(
  files: ReadonlyArray<{ filename: string; contentType: string; content: Buffer }>,
): NotifyAttachment[] {
  return files.map((f) => ({
    filename: f.filename,
    contentType: f.contentType,
    data: f.content.toString('base64'),
  }));
}

/**
 * Splits the support recipients for notification-service, which takes one `to`:
 * the first `SUPPORT_EMAIL` address is `to`, and the other addresses plus
 * `SUPPORT_CC_EMAIL`, de-duplicated without regard to case, are `cc`.
 *
 * @param to - `SUPPORT_EMAIL`, comma-separated.
 * @param cc - `SUPPORT_CC_EMAIL`, comma-separated, when set.
 */
export function splitSupportRecipients(
  to: string,
  cc: string | undefined,
): { to: string; cc: string[] } {
  const [first = '', ...rest] = addressList(to);
  const seen = new Set([first.toLowerCase()]);
  const copies = [...rest, ...addressList(cc ?? '')].filter((address) => {
    const key = address.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
  return { to: first, cc: copies };
}

function addressList(raw: string): string[] {
  return raw
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
}
