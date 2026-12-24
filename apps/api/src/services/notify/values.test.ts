/**
 * Unit tests for the notification-service value formats (`@aggregator-dpg/api`).
 */
import { describe, expect, it } from 'vitest';
import {
  coordinatorJoinedContent,
  formatExpiryDate,
  orgJoinedContent,
  knownAsContent,
  splitSupportRecipients,
  supportRequestContent,
} from './values.js';

describe('formatExpiryDate', () => {
  it('writes the day, short month and year', () => {
    expect(formatExpiryDate(new Date('2026-10-15T00:00:00Z'))).toBe('15 Oct 2026');
  });
});

describe('fallbacks for empty text', () => {
  it('names a joiner without a name by their email', () => {
    const content = coordinatorJoinedContent({
      joinerName: '  ',
      joinerEmail: 'asha@x.org',
      orgName: '',
      consoleUrl: 'http://portal/console',
    });
    expect(content.variables).toMatchObject({ joinerName: 'asha@x.org', orgName: '—' });
  });

  it('sends an empty parent or org name as a dash', () => {
    const vars = { orgName: '', parentName: '', consoleUrl: 'http://portal/console' };
    expect(knownAsContent(vars).variables).toMatchObject({ orgName: '—', parentName: '—' });
    expect(orgJoinedContent({ ...vars, ownerEmail: 'o@x.org' }).variables).toMatchObject({
      orgName: '—',
      parentName: '—',
    });
  });
});

describe('supportRequestContent', () => {
  const base = {
    type: 'complaint' as const,
    name: '',
    email: null,
    phone: null,
    details: 'It broke',
    reference: 'SUP-20261216-ABC123',
    link: 'http://portal',
    teamName: 'Blue Dots',
    submittedAt: new Date('2026-12-16T12:54:00Z'),
  };

  it('formats submittedAt in India time and fills missing contact details with a dash', () => {
    expect(supportRequestContent(base)).toEqual({
      event_type: 'aggregator.support.request',
      variables: {
        type: 'Complaint',
        name: '—',
        email: '—',
        phone: '—',
        details: 'It broke',
        reference: 'SUP-20261216-ABC123',
        link: 'http://portal',
        submittedAt: '16 Dec 2026, 06:24 pm IST',
      },
    });
  });

  it('lists attachments with their sizes', () => {
    const content = supportRequestContent({
      ...base,
      attachments: [
        { filename: 'a.png', bytes: 2048 },
        { filename: 'b.mp3', bytes: 10 },
      ],
    });
    expect(content.event_type).toBe('aggregator.support.request.with_attachments');
    expect(content.variables).toMatchObject({
      attachmentCount: '2',
      attachmentList: 'a.png (2.0 KB), b.mp3 (10 B)',
    });
  });
});

describe('splitSupportRecipients', () => {
  it('keeps the first address as to and de-duplicates the rest as cc', () => {
    expect(splitSupportRecipients('a@x.org, B@x.org', 'b@x.org, A@x.org,c@x.org')).toEqual({
      to: 'a@x.org',
      cc: ['B@x.org', 'c@x.org'],
    });
  });

  it('gives an empty cc for a single address', () => {
    expect(splitSupportRecipients('a@x.org', undefined)).toEqual({ to: 'a@x.org', cc: [] });
  });
});
