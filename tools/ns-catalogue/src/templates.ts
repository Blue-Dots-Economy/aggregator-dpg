/**
 * The aggregator's notification-service templates: each event type, its fixed
 * variable contract, and how the frozen renderers produce it.
 *
 * Part of the `ns-catalogue` tool. Every template is rendered with each
 * variable set to its own `{{token}}`, so notification-service fills in the
 * values at send time.
 *
 * @module ns-catalogue
 */

import {
  AGGREGATOR_EVENT_CONTRACTS,
  type AggregatorEventType,
  type NsVariableSpec,
} from '@aggregator-dpg/ns-contracts/interface';
import { renderExportEmail } from './legacy/export-email.js';
import { renderCase, type RenderedEmail } from './legacy/render-case.js';
import { getEmailBrand, heading, preformattedPara, renderShell } from './legacy/shared.js';
import { renderSupportRequest } from './legacy/support-request.js';

/** One aggregator template. */
export interface AggregatorTemplate {
  /** Template key and policy event type. */
  key: AggregatorEventType;
  /** Fixed variable contract. */
  variables: readonly NsVariableSpec[];
  /** Renders the template with the active copy and brand. */
  render: () => RenderedEmail;
}

/** The placeholder NS replaces with a variable's value. */
function token(name: string): string {
  return `{{${name}}}`;
}

/**
 * Pairs an event type's contract with its renderer.
 *
 * @param key - Event type in the shared contracts.
 */
function template(key: AggregatorEventType, render: () => RenderedEmail): AggregatorTemplate {
  return { key, variables: AGGREGATOR_EVENT_CONTRACTS[key], render };
}

/**
 * Builds a template from an API email case, supplying exactly the contract's
 * variables, so a case's optional copy follows the contract.
 *
 * @param caseId - Case in the frozen case registry.
 */
function caseTemplate(key: AggregatorEventType, caseId: string): AggregatorTemplate {
  const values = Object.fromEntries(
    AGGREGATOR_EVENT_CONTRACTS[key].map((v) => [v.name, token(v.name)]),
  );
  return template(key, () => renderCase(caseId, values));
}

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
  caseTemplate('aggregator.invite.coordinator', 'coordinator_invite'),
  caseTemplate('aggregator.invite.coordinator.named', 'coordinator_invite'),
  caseTemplate('aggregator.invite.org', 'org_invite'),
  caseTemplate('aggregator.invite.org.named', 'org_invite'),
  caseTemplate('aggregator.invite.existing_account', 'invite_existing_account'),
  caseTemplate('aggregator.joined.coordinator', 'coordinator_joined'),
  caseTemplate('aggregator.joined.org', 'org_joined'),
  caseTemplate('aggregator.org.admin_action', 'org_admin_action'),
  caseTemplate('aggregator.org.known_as', 'org_known_as'),
  template('aggregator.support.request', () => renderSupport(false)),
  template('aggregator.support.request.with_attachments', () => renderSupport(true)),
  template('aggregator.campaign.message', renderCampaignFrame),
  template('aggregator.export.ready', () =>
    renderExportEmail({
      orgId: token('orgId'),
      purpose: token('purpose'),
      exported: token('exported'),
      skipped: token('skipped'),
      url: token('downloadUrl'),
      expiresAt: token('expiresAt'),
    }),
  ),
];
