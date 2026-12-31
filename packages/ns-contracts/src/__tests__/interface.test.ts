import { describe, expect, it } from 'vitest';
import { AGGREGATOR_EVENT_CONTRACTS } from '../interface.js';

/** The fixed contracts: variable names, with `url` and `sensitive` marked. */
const INVITE = ['expiresOn', 'inviteUrl:url:sensitive', 'inviterEmail', 'orgName'];
const SUPPORT = [
  'details:sensitive',
  'email',
  'link:url',
  'name',
  'phone',
  'reference',
  'submittedAt',
  'type',
];
const EXPECTED: Record<string, string[]> = {
  'aggregator.campaign.message': ['body:sensitive', 'subject'],
  'aggregator.export.ready': [
    'downloadUrl:url:sensitive',
    'expiresAt',
    'exported',
    'orgId',
    'purpose',
    'skipped',
  ],
  'aggregator.invite.coordinator': INVITE,
  'aggregator.invite.coordinator.named': [...INVITE, 'recipientName'],
  'aggregator.invite.existing_account': ['orgName', 'signInUrl:url'],
  'aggregator.invite.org': INVITE,
  'aggregator.invite.org.named': [...INVITE, 'recipientName'],
  'aggregator.joined.coordinator': ['consoleUrl:url', 'joinerEmail', 'joinerName', 'orgName'],
  'aggregator.joined.org': ['consoleUrl:url', 'orgName', 'ownerEmail', 'parentName'],
  'aggregator.org.admin_action': ['action', 'consoleUrl:url', 'orgName'],
  'aggregator.org.known_as': ['consoleUrl:url', 'orgName', 'parentName'],
  'aggregator.support.request': SUPPORT,
  'aggregator.support.request.with_attachments': [...SUPPORT, 'attachmentCount', 'attachmentList'],
};

describe('AGGREGATOR_EVENT_CONTRACTS', () => {
  it('holds every event type with its required variables, url and sensitive flags', () => {
    const actual = Object.fromEntries(
      Object.entries(AGGREGATOR_EVENT_CONTRACTS).map(([event, variables]) => [
        event,
        variables
          .map((v) =>
            [v.name, v.type === 'url' ? 'url' : '', v.sensitive ? 'sensitive' : '']
              .filter(Boolean)
              .join(':'),
          )
          .sort(),
      ]),
    );

    expect(actual).toEqual(
      Object.fromEntries(Object.entries(EXPECTED).map(([event, names]) => [event, names.sort()])),
    );
    expect(
      Object.values(AGGREGATOR_EVENT_CONTRACTS)
        .flat()
        .every((v) => v.required),
    ).toBe(true);
  });
});
