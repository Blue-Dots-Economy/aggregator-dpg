/**
 * The variables the aggregator sends with each notification-service event.
 *
 * Part of the `@aggregator-dpg/ns-contracts` package. The `ns-catalogue` tool
 * builds each template from these contracts, and the API and worker tests
 * check the variables they send against them.
 *
 * @module @aggregator-dpg/ns-contracts/interface
 */

/** One variable of a template's contract, in notification-service's catalogue shape. */
export interface NsVariableSpec {
  name: string;
  required: boolean;
  type: 'string' | 'url';
  /** NS stores no values and no job copy for a send with a sensitive variable. */
  sensitive?: true;
}

const text = (name: string): NsVariableSpec => ({ name, required: true, type: 'string' });
const url = (name: string): NsVariableSpec => ({ name, required: true, type: 'url' });
const sensitive = (spec: NsVariableSpec): NsVariableSpec => ({ ...spec, sensitive: true });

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

const CONTRACTS = {
  'aggregator.invite.coordinator': INVITE,
  'aggregator.invite.coordinator.named': INVITE_NAMED,
  'aggregator.invite.org': INVITE,
  'aggregator.invite.org.named': INVITE_NAMED,
  'aggregator.invite.existing_account': [text('orgName'), url('signInUrl')],
  'aggregator.joined.coordinator': [
    text('joinerName'),
    text('joinerEmail'),
    text('orgName'),
    url('consoleUrl'),
  ],
  'aggregator.joined.org': [
    text('orgName'),
    text('ownerEmail'),
    text('parentName'),
    url('consoleUrl'),
  ],
  'aggregator.org.admin_action': [text('orgName'), text('action'), url('consoleUrl')],
  'aggregator.org.known_as': [text('orgName'), text('parentName'), url('consoleUrl')],
  'aggregator.support.request': SUPPORT,
  'aggregator.support.request.with_attachments': [
    ...SUPPORT,
    text('attachmentCount'),
    text('attachmentList'),
  ],
  'aggregator.campaign.message': [text('subject'), sensitive(text('body'))],
  'aggregator.export.ready': [
    text('orgId'),
    text('purpose'),
    text('exported'),
    text('skipped'),
    sensitive(url('downloadUrl')),
    text('expiresAt'),
  ],
};

/** An aggregator event type; it is also the event's template key. */
export type AggregatorEventType = keyof typeof CONTRACTS;

/** Each aggregator event type and the fixed variables its template takes. */
export const AGGREGATOR_EVENT_CONTRACTS: Readonly<
  Record<AggregatorEventType, readonly NsVariableSpec[]>
> = CONTRACTS;
