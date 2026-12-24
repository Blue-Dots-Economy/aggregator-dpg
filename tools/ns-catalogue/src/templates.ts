/**
 * The aggregator's notification-service templates: each key, its fixed
 * variable contract, and how the frozen renderers produce it.
 *
 * Part of the `ns-catalogue` tool. Every template is rendered with each
 * variable set to its own `{{token}}`, so notification-service fills in the
 * values at send time. The contracts are shared with the aggregator code that
 * sends these events; a change here must reach it too.
 *
 * @module ns-catalogue
 */

import { renderExportEmail } from './legacy/export-email.js';
import { renderCase, type RenderedEmail } from './legacy/render-case.js';
import { getEmailBrand, heading, preformattedPara, renderShell } from './legacy/shared.js';
import { renderSupportRequest } from './legacy/support-request.js';
import type { NsVariableSpec } from './ns-rules.js';

/** One aggregator template. */
export interface AggregatorTemplate {
  /** Template key and policy event type. */
  key: string;
  /** Fixed variable contract. */
  variables: readonly NsVariableSpec[];
  /** Renders the template with the active copy and brand. */
  render: () => RenderedEmail;
}

const text = (name: string): NsVariableSpec => ({ name, required: true, type: 'string' });
const url = (name: string): NsVariableSpec => ({ name, required: true, type: 'url' });
/** NS stores no values and no job copy for a send with a sensitive variable. */
const sensitive = (spec: NsVariableSpec): NsVariableSpec => ({ ...spec, sensitive: true });

/** The placeholder NS replaces with a variable's value. */
function token(name: string): string {
  return `{{${name}}}`;
}

/**
 * Builds a template from an API email case, supplying exactly the contract's
 * variables, so a case's optional copy follows the contract.
 *
 * @param caseId - Case in the frozen case registry.
 * @param variables - Fixed contract.
 */
function caseTemplate(
  key: string,
  caseId: string,
  variables: readonly NsVariableSpec[],
): AggregatorTemplate {
  const values = Object.fromEntries(variables.map((v) => [v.name, token(v.name)]));
  return { key, variables, render: () => renderCase(caseId, values) };
}

const INVITE = [
  text('orgName'),
  text('inviterEmail'),
  text('expiresOn'),
  sensitive(url('inviteUrl')),
];
const INVITE_NAMED = [...INVITE, text('recipientName')];

const SUPPORT = [
  text('type'),
  text('name'),
  text('email'),
  text('phone'),
  sensitive(text('details')),
  text('reference'),
  url('link'),
  text('submittedAt'),
];
const SUPPORT_WITH_ATTACHMENTS = [...SUPPORT, text('attachmentCount'), text('attachmentList')];

/**
 * Renders the support email with every field as its token.
 *
 * @param withAttachments - Whether the attachments line is present.
 */
function renderSupport(withAttachments: boolean): RenderedEmail {
  return renderSupportRequest({
    type: token('type'),
    name: token('name'),
    email: token('email'),
    phone: token('phone'),
    details: token('details'),
    reference: token('reference'),
    link: token('link'),
    teamName: getEmailBrand().short_name,
    submittedAt: token('submittedAt'),
    ...(withAttachments
      ? { attachments: { count: token('attachmentCount'), list: token('attachmentList') } }
      : {}),
  });
}

/**
 * Renders the one frame every campaign email is sent in: the shell, the
 * subject as the heading, then the body as plain text with its line breaks.
 */
function renderCampaignFrame(): RenderedEmail {
  const subject = token('subject');
  const body = token('body');
  return {
    subject,
    html: renderShell({
      preheader: subject,
      bodyHtml: `${heading(subject)}\n${preformattedPara(body)}`,
    }),
    text: `${subject}\n\n${body}\n\nSent by ${getEmailBrand().long_name}. If you received this in error, ignore it.\n`,
  };
}

/** Every aggregator template, one per event type. */
export const AGGREGATOR_TEMPLATES: readonly AggregatorTemplate[] = [
  caseTemplate('aggregator.invite.coordinator', 'coordinator_invite', INVITE),
  caseTemplate('aggregator.invite.coordinator.named', 'coordinator_invite', INVITE_NAMED),
  caseTemplate('aggregator.invite.org', 'org_invite', INVITE),
  caseTemplate('aggregator.invite.org.named', 'org_invite', INVITE_NAMED),
  caseTemplate('aggregator.invite.existing_account', 'invite_existing_account', [
    text('orgName'),
    url('signInUrl'),
  ]),
  caseTemplate('aggregator.joined.coordinator', 'coordinator_joined', [
    text('joinerName'),
    text('joinerEmail'),
    text('orgName'),
    url('consoleUrl'),
  ]),
  caseTemplate('aggregator.joined.org', 'org_joined', [
    text('orgName'),
    text('ownerEmail'),
    text('parentName'),
    url('consoleUrl'),
  ]),
  caseTemplate('aggregator.org.admin_action', 'org_admin_action', [
    text('orgName'),
    text('action'),
    url('consoleUrl'),
  ]),
  caseTemplate('aggregator.org.known_as', 'org_known_as', [
    text('orgName'),
    text('parentName'),
    url('consoleUrl'),
  ]),
  {
    key: 'aggregator.support.request',
    variables: SUPPORT,
    render: () => renderSupport(false),
  },
  {
    key: 'aggregator.support.request.with_attachments',
    variables: SUPPORT_WITH_ATTACHMENTS,
    render: () => renderSupport(true),
  },
  {
    key: 'aggregator.campaign.message',
    variables: [text('subject'), sensitive(text('body'))],
    render: renderCampaignFrame,
  },
  {
    key: 'aggregator.export.ready',
    variables: [
      text('orgId'),
      text('purpose'),
      text('exported'),
      text('skipped'),
      sensitive(url('downloadUrl')),
      text('expiresAt'),
    ],
    render: () =>
      renderExportEmail({
        orgId: token('orgId'),
        purpose: token('purpose'),
        exported: token('exported'),
        skipped: token('skipped'),
        url: token('downloadUrl'),
        expiresAt: token('expiresAt'),
      }),
  },
];
