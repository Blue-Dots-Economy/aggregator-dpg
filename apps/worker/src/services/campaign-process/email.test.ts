/**
 * Unit tests for the campaign email channel: the whole handler
 * (`runEmailForJob`) and the per-recipient send loop it drives.
 *
 * @module @aggregator-dpg/worker
 */
import { describe, it, expect } from 'vitest';
import { ok, err } from '@aggregator-dpg/shared-primitives/result';
import { ConfigError, UpstreamError } from '@aggregator-dpg/shared-primitives/errors';
import {
  DisabledNotificationClient,
  NotifyTokenRefusedError,
  NotifyTransportError,
} from '@aggregator-dpg/notification-client';
import type { NotifyEvent } from '@aggregator-dpg/notification-client';
import { NotificationClientFake } from '@aggregator-dpg/notification-client/testing';
import { AGGREGATOR_EVENT_CONTRACTS } from '@aggregator-dpg/ns-contracts/interface';
import type {
  SignalStackDecryptedProfileRow,
  SignalStackFetchDecryptedProfilesQuery,
} from '@aggregator-dpg/signalstack-writer/interface';
import type { JobStatusCounts, ProcessingJob } from '../campaign-job-client.js';
import type { CampaignJobDeps, RunnableJob } from './index.js';
import {
  runEmailForJob,
  sendCampaignEmails,
  type EmailCollaborators,
  type EmailSendDeps,
} from './email.js';

function row(
  itemId: string,
  contact: SignalStackDecryptedProfileRow['contact'] = {
    name: { value: 'Asha', source: 'item' },
    email: { value: `${itemId}@example.com`, source: 'user' },
  },
): SignalStackDecryptedProfileRow {
  return {
    item_id: itemId,
    item_network: 'blue_dot',
    item_domain: 'seeker',
    item_type: 'profile_1.0',
    item_state: {},
    ...(contact ? { contact } : {}),
    created_at: '2026-08-01T00:00:00.000Z',
    verification_status: 'pending',
    verified_fields: [],
    signed_at: null,
    updated_at: '2026-08-01T00:00:00.000Z',
  };
}

const TEMPLATE = { subject: 'Hi {{first_name}}', bodyMarkdown: 'Hello {{name}}' };

/** Zero item-status tally — `jobHarness`'s `rollUpStatus`/`countItems` never drive an assertion in this file (that's `index.test.ts`'s job). */
const ZERO_COUNTS: JobStatusCounts = {
  total: 0,
  pending: 0,
  resolved: 0,
  submitted: 0,
  sent: 0,
  skipped_not_owned: 0,
  skipped_no_contact: 0,
  duplicate_active: 0,
  failed: 0,
};

/** Budget of one send in these tests; long enough for the fake's retries. */
const SEND_BUDGET_MS = 1_000;

/** A fake that takes a moment per send, so concurrent sends overlap observably. */
class TrackingClient extends NotificationClientFake {
  inFlight = 0;
  maxInFlight = 0;

  override async send(event: NotifyEvent) {
    this.inFlight += 1;
    this.maxInFlight = Math.max(this.maxInFlight, this.inFlight);
    await new Promise((resolve) => setTimeout(resolve, 1));
    this.inFlight -= 1;
    return super.send(event);
  }
}

interface Harness {
  deps: EmailSendDeps;
  client: TrackingClient;
  marks: Array<{ itemId: string; status: string; reason?: string; ref?: string }>;
  heartbeats: () => number;
}

function harness(over: Partial<Pick<EmailSendDeps, 'concurrency'>> = {}): Harness {
  const client = new TrackingClient();
  const marks: Harness['marks'] = [];
  let heartbeats = 0;

  const deps: EmailSendDeps = {
    notify: { client, budgetMs: SEND_BUDGET_MS },
    jobId: 'job-1',
    concurrency: 5,
    heartbeat: async () => {
      heartbeats += 1;
    },
    markRecipient: async (itemId, status, detail) => {
      marks.push({
        itemId,
        status,
        ...(detail?.reason ? { reason: detail.reason } : {}),
        ...(detail?.providerRef ? { ref: detail.providerRef } : {}),
      });
    },
    log: { info: () => undefined },
    ...over,
  };
  return { deps, client, marks, heartbeats: () => heartbeats };
}

describe('sendCampaignEmails', () => {
  it('sends per recipient and reports sent with the event id', async () => {
    const h = harness();
    const summary = await sendCampaignEmails([row('a')], TEMPLATE, h.deps);

    expect(summary).toEqual({ sent: 1, skippedNoContact: 0, failed: 0, transient: [] });
    expect(h.client.sent[0]!.to).toEqual({ email: 'a@example.com' });
    expect(h.client.sent[0]!.variables.subject).toBe('Hi Asha');
    expect(h.marks).toEqual([{ itemId: 'a', status: 'sent', ref: 'fake-event-1' }]);
  });

  it('sets Reply-To only when the template carries one', async () => {
    const withReply = harness();
    await sendCampaignEmails([row('a')], { ...TEMPLATE, replyTo: 'x@y.example' }, withReply.deps);
    expect(withReply.client.sent[0]!.reply_to).toBe('x@y.example');

    const without = harness();
    await sendCampaignEmails([row('a')], TEMPLATE, without.deps);
    expect(without.client.sent[0]!).not.toHaveProperty('reply_to');
  });

  it('reports a recipient with no email as skipped_no_contact and sends nothing', async () => {
    const h = harness();
    const summary = await sendCampaignEmails(
      [row('a', { name: { value: 'Ravi', source: 'item' } })],
      TEMPLATE,
      h.deps,
    );
    expect(summary).toEqual({ sent: 0, skippedNoContact: 1, failed: 0, transient: [] });
    expect(h.client.sent).toHaveLength(0);
    expect(h.marks).toEqual([
      { itemId: 'a', status: 'skipped_no_contact', reason: 'no_email_address' },
    ]);
  });

  it('records a render failure terminally rather than burning every attempt', async () => {
    const h = harness();
    const summary = await sendCampaignEmails(
      [row('a')],
      // A body that makes the Markdown parser throw is hard to construct, so
      // drive the same branch by making the template itself invalid input.
      { subject: 'S', bodyMarkdown: null as unknown as string },
      h.deps,
    );
    expect(summary.failed).toBe(1);
    expect(h.marks).toEqual([{ itemId: 'a', status: 'failed', reason: 'render_failed' }]);
    expect(h.client.sent).toHaveLength(0);
  });

  it('beats the heartbeat during a long batch', async () => {
    const h = harness({ concurrency: 4 });
    const rows = Array.from({ length: 50 }, (_, i) => row(`r${i}`));
    await sendCampaignEmails(rows, TEMPLATE, h.deps);
    // 50 recipients at one heartbeat per 25 → the watchdog sees progress
    // instead of flagging an actively-sending job `stalled`.
    expect(h.heartbeats()).toBeGreaterThanOrEqual(2);
  });

  it('never exceeds the configured send concurrency', async () => {
    const h = harness({ concurrency: 2 });
    const rows = Array.from({ length: 8 }, (_, i) => row(`r${i}`));
    const summary = await sendCampaignEmails(rows, TEMPLATE, h.deps);

    expect(summary.sent).toBe(8);
    expect(h.client.maxInFlight).toBeLessThanOrEqual(2);
  });

  it('is a no-op for an empty recipient list', async () => {
    const h = harness();
    expect(await sendCampaignEmails([], TEMPLATE, h.deps)).toEqual({
      sent: 0,
      skippedNoContact: 0,
      failed: 0,
      transient: [],
    });
    expect(h.client.sent).toHaveLength(0);
  });
});

// ─── The channel handler end-to-end (runEmailForJob) ────────────────────────
// The send loop above is covered in isolation; these drive the handler itself:
// content validation, the terminal-item retry guard, the decrypt projection,
// and the per-item status writes.

function job(over: Partial<RunnableJob> = {}): RunnableJob {
  return {
    id: 'job-1',
    channel: 'email',
    status: 'processing',
    orgId: 'org-1',
    requester: { userId: 'user-1', userType: 'coordinator', active: true },
    caller: { actingOrgId: 'org-1', coordinatorId: 'user-1' },
    metadata: [{ key: 'purpose', value: 'audit' }],
    content: { subject: 'Hello {{first_name}}', body_markdown: 'Hi **{{name}}**, news.' },
    requestedBy: 'user@org.example',
    requestId: null,
    notifiedAt: null,
    items: [{ itemId: 'item-1', action: null, status: 'pending', providerBatchRef: null }],
    ...over,
  };
}

function profileRow(
  itemId: string,
  contact: SignalStackDecryptedProfileRow['contact'] = {
    name: { value: 'Asha', source: 'item' },
    email: { value: 'asha@example.com', source: 'user' },
    phone: { value: '+910000000000', source: 'item' },
  },
): SignalStackDecryptedProfileRow {
  return {
    item_id: itemId,
    item_network: 'blue_dot',
    item_domain: 'seeker',
    item_type: 'profile_1.0',
    item_state: {},
    ...(contact ? { contact } : {}),
    created_at: '2026-08-01T00:00:00.000Z',
    verification_status: 'pending',
    verified_fields: [],
    signed_at: null,
    updated_at: '2026-08-01T00:00:00.000Z',
  };
}

function pendingItem(itemId: string, status = 'pending') {
  return { itemId, action: null, status, providerBatchRef: null } as ProcessingJob['items'][number];
}

interface JobHarness {
  deps: CampaignJobDeps;
  client: NotificationClientFake;
  itemMarks: Array<{ itemId: string; status: string; err?: string; ref?: string }>;
  queries: SignalStackFetchDecryptedProfilesQuery[];
  heartbeats: () => number;
  logs: { info: object[]; warn: object[]; error: object[] };
}

function jobHarness(
  theJob: ProcessingJob,
  over: Partial<EmailCollaborators> = {},
  attempt?: CampaignJobDeps['attempt'],
): JobHarness {
  const client = new NotificationClientFake();
  const itemMarks: JobHarness['itemMarks'] = [];
  const queries: SignalStackFetchDecryptedProfilesQuery[] = [];
  const logs = { info: [] as object[], warn: [] as object[], error: [] as object[] };
  let heartbeats = 0;

  const deps: CampaignJobDeps = {
    client: {
      getJobForProcessing: async () => theJob,
      markItem: async (_jobId, itemId, status, reason, providerRef) => {
        itemMarks.push({
          itemId,
          status,
          ...(reason ? { err: reason } : {}),
          ...(providerRef ? { ref: providerRef } : {}),
        });
      },
      heartbeat: async () => {
        heartbeats++;
      },
      setJobStatus: async () => undefined,
      rollUpStatus: async () => ({ status: 'completed', counts: ZERO_COUNTS }),
      setNotifiedAt: async () => undefined,
      failPendingItems: async () => undefined,
      markSubmitted: async () => undefined,
      setProviderResponse: async () => undefined,
      countItems: async () => ZERO_COUNTS,
    },
    export: {
      fetchDecryptedProfiles: async () => ok({ profiles: [], skipped: [] }),
      putObject: async () => undefined,
      signDownloadUrl: async (key) => ({ url: `https://signed/${key}`, key, expiresAt: 'x' }),
      notify: { client: new NotificationClientFake(), budgetMs: SEND_BUDGET_MS },
    },
    email: {
      fetchDecryptedProfiles: async (q) => {
        queries.push(q);
        return ok({ profiles: (q.itemIds ?? []).map((id) => profileRow(id)), skipped: [] });
      },
      notify: { client, budgetMs: SEND_BUDGET_MS },
      ...over,
    },
    config: {
      decryptChunk: 500,
      fieldSet: 'contact',
      recipientMode: 'requester',
      emailSendConcurrency: 5,
    },
    log: {
      info: (o) => logs.info.push(o),
      warn: (o) => logs.warn.push(o),
      error: (o) => logs.error.push(o),
    },
    ...(attempt ? { attempt } : {}),
  };
  return { deps, client, itemMarks, queries, heartbeats: () => heartbeats, logs };
}

describe('runEmailForJob', () => {
  it('emails every resolved recipient and records the event id', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(2);
    expect(h.client.sent[0]!.variables.subject).toBe('Hello Asha');
    expect(h.itemMarks).toContainEqual({ itemId: 'a', status: 'sent', ref: 'fake-event-1' });
    expect(h.itemMarks).toContainEqual({ itemId: 'b', status: 'sent', ref: 'fake-event-2' });
    expect(h.heartbeats()).toBeGreaterThanOrEqual(1);
  });

  it('passes Reply-To through from the job content when set', async () => {
    const theJob = job({
      content: { subject: 'S', body_markdown: 'B', reply_to: 'campaign@org.example' },
    });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);
    expect(h.client.sent[0]!.reply_to).toBe('campaign@org.example');
  });

  it('requests only the contact fields the template references', async () => {
    const noTokens = job({ content: { subject: 'Hi', body_markdown: 'No tokens here' } });
    const h1 = jobHarness(noTokens);
    await runEmailForJob(noTokens, h1.deps);
    // No placeholders → only the address itself is needed.
    expect(h1.queries[0]).toMatchObject({ fields: [], contact: ['email'] });

    const withPhone = job({ content: { subject: 'Hi {{name}}', body_markdown: '{{phone}}' } });
    const h2 = jobHarness(withPhone);
    await runEmailForJob(withPhone, h2.deps);
    expect(h2.queries[0]!.contact).toEqual(['email', 'name', 'phone']);
  });

  it('marks a recipient with no email address skipped_no_contact, not failed', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob, {
      fetchDecryptedProfiles: async () =>
        ok({
          profiles: [profileRow('a'), profileRow('b', { name: { value: 'Ravi', source: 'item' } })],
          skipped: [],
        }),
    });
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(1);
    expect(h.itemMarks).toContainEqual({
      itemId: 'b',
      status: 'skipped_no_contact',
      err: 'no_email_address',
    });
  });

  it('scopes the decrypt to the job org (cross-org PII guard)', async () => {
    const theJob = job({ caller: { actingOrgId: 'org-scoped-check', coordinatorId: 'user-1' } });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);
    // A regression that dropped or hardcoded this would leak another org's PII.
    expect(h.queries[0]).toMatchObject({
      actingOrgId: 'org-scoped-check',
      coordinatorId: 'user-1',
    });
  });

  it('fails an id Signals returns in neither profiles nor skipped', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('ghost')] });
    const h = jobHarness(theJob, {
      // `ghost` is simply absent from both lists.
      fetchDecryptedProfiles: async () => ok({ profiles: [profileRow('a')], skipped: [] }),
    });
    await runEmailForJob(theJob, h.deps);

    // Left `pending` it would strand the job until the watchdog stamped a
    // generic `stalled`, with no per-item reason.
    expect(h.itemMarks).toContainEqual({
      itemId: 'ghost',
      status: 'failed',
      err: 'decrypt_missing',
    });
  });

  it('fails the items when the stored content has an unknown placeholder', async () => {
    // The API rejects these at submit; the worker re-asserts the same guarantee
    // against the persisted row rather than rendering a literal token.
    const theJob = job({ content: { subject: 'Hi {{city}}', body_markdown: 'b' } });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(0);
    expect(h.itemMarks).toEqual([
      { itemId: 'item-1', status: 'failed', err: 'invalid_email_content' },
    ]);
  });

  it('fails the items when the stored reply_to is not an email (canonical schema)', async () => {
    const theJob = job({
      content: { subject: 'S', body_markdown: 'b', reply_to: 'not-an-email' },
    });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);
    expect(h.client.sent).toHaveLength(0);
    expect(h.itemMarks).toEqual([
      { itemId: 'item-1', status: 'failed', err: 'invalid_email_content' },
    ]);
  });

  it('marks an unowned id skipped_not_owned without emailing it', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob, {
      fetchDecryptedProfiles: async () => ok({ profiles: [profileRow('a')], skipped: ['b'] }),
    });
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(1);
    expect(h.itemMarks).toContainEqual({
      itemId: 'b',
      status: 'skipped_not_owned',
      err: 'not_owned_by_org',
    });
  });

  it('records a per-recipient refusal without aborting the batch', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob);
    h.deps.config.emailSendConcurrency = 1;
    h.client.enqueue(ok({ ok: false, status: 400, error: 'validation_failed' }));
    await runEmailForJob(theJob, h.deps);

    expect(h.itemMarks).toEqual([
      { itemId: 'a', status: 'failed', err: 'ns_validation_failed' },
      { itemId: 'b', status: 'sent', ref: 'fake-event-2' },
    ]);
  });

  it('never re-emails an item already sent when the job is retried', async () => {
    // Attempt 2 of the same job: `a` was sent last time (terminal), `b` was not.
    const theJob = job({ items: [pendingItem('a', 'sent'), pendingItem('b')] });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(1);
    // The retry must not even ask Signals about the already-sent item.
    expect(h.queries[0]!.itemIds).toEqual(['b']);
    expect(h.itemMarks.map((m) => m.itemId)).toEqual(['b']);
  });

  it('emails nobody when every item is already terminal (full retry)', async () => {
    const theJob = job({ items: [pendingItem('a', 'sent')] });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(0);
    expect(h.itemMarks).toHaveLength(0);
    expect(h.queries).toHaveLength(0);
  });

  it('fails the job items (not the process) when the stored content is malformed', async () => {
    const theJob = job({ content: { subject: 'only a subject' } });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    // Deterministic — a retry cannot fix it, so the items reach a terminal
    // status instead of the job being left `processing` for the watchdog.
    expect(h.client.sent).toHaveLength(0);
    expect(h.itemMarks).toEqual([
      { itemId: 'item-1', status: 'failed', err: 'invalid_email_content' },
    ]);
    expect(h.logs.error).toHaveLength(1);
  });

  it('throws (so BullMQ retries) when the decrypt fails', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {
      fetchDecryptedProfiles: async () => err(new UpstreamError('signals down', { code: 'X' })),
    });
    await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(/email decrypt failed/);
    expect(h.client.sent).toHaveLength(0);
  });

  it('throws when a contact projection returns no contact block', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {
      // A row with NO contact block at all — what an older Signals returns.
      // `profileRow`'s default would supply one, so build it explicitly.
      fetchDecryptedProfiles: async () =>
        ok({
          profiles: [
            {
              item_id: 'item-1',
              item_network: 'blue_dot',
              item_domain: 'seeker',
              item_type: 'profile_1.0',
              item_state: {},
              created_at: '2026-08-01T00:00:00.000Z',
              verification_status: 'pending',
              verified_fields: [],
              signed_at: null,
              updated_at: '2026-08-01T00:00:00.000Z',
            },
          ],
          skipped: [],
        }),
    });
    await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(/did not reveal contact/);
    expect(h.client.sent).toHaveLength(0);
  });

  it('logs a skip and sends nothing when no item is owned', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {
      fetchDecryptedProfiles: async () => ok({ profiles: [], skipped: ['item-1'] }),
    });
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toHaveLength(0);
    expect(JSON.stringify(h.logs.warn)).toContain('no_resolvable_items');
  });

  it('throws when the email collaborators are not wired', async () => {
    const theJob = job();
    const h = jobHarness(theJob);
    const deps: CampaignJobDeps = { ...h.deps };
    delete deps.email;
    await expect(runEmailForJob(theJob, deps)).rejects.toThrow(/not wired/);
  });

  it('never logs the recipient address or other contact PII', async () => {
    const theJob = job();
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);
    const serialized = JSON.stringify([...h.logs.info, ...h.logs.warn, ...h.logs.error]);
    expect(serialized).not.toContain('asha@example.com');
    expect(serialized).not.toContain('+910000000000');
    expect(serialized).not.toContain('Asha');
  });
});

// ─── notification-service's answers ─────────────────────────────────────────

describe('runEmailForJob through notification-service', () => {
  /** Signals returns this contact for every requested item. */
  function contactOf(contact: SignalStackDecryptedProfileRow['contact']) {
    return {
      fetchDecryptedProfiles: async (q: SignalStackFetchDecryptedProfilesQuery) =>
        ok({ profiles: (q.itemIds ?? []).map((id) => profileRow(id, contact)), skipped: [] }),
    };
  }

  const refusal = (status: number, error: string, kind?: 'caller' | 'configuration') =>
    ok({ ok: false as const, status, error, ...(kind ? { kind } : {}) });
  const unavailable = refusal(503, 'idempotency_store_unavailable');

  it('sends one bulk campaign event per recipient with its key, Reply-To and request id', async () => {
    const theJob = job({
      requestId: 'req-1',
      content: {
        subject: 'Hello {{first_name}}',
        body_markdown: 'Hi **{{name}}**, news.',
        reply_to: 'campaign@org.example',
      },
    });
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    expect(h.client.sent).toEqual([
      {
        event_type: 'aggregator.campaign.message',
        to: { email: 'asha@example.com' },
        variables: { subject: 'Hello Asha', body: 'Hi Asha, news.' },
        priority: 'bulk',
        idempotency_key: 'aggregator:campaign:job-1:item-1',
        correlation_id: 'req-1',
        reply_to: 'campaign@org.example',
      },
    ]);
    // `sent` stores notification-service's event id.
    expect(h.itemMarks).toEqual([{ itemId: 'item-1', status: 'sent', ref: 'fake-event-1' }]);
  });

  it('sends exactly the variables the aggregator.campaign.message contract declares', async () => {
    const theJob = job();
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);

    const declared = AGGREGATOR_EVENT_CONTRACTS['aggregator.campaign.message'].map((s) => s.name);
    expect(h.client.sent.map((e) => e.event_type)).toEqual(['aggregator.campaign.message']);
    expect(Object.keys(h.client.sent[0]!.variables).sort()).toEqual(declared.sort());
  });

  it('turns the Markdown into text before substituting, so a name is never read as Markdown', async () => {
    const theJob = job({
      content: { subject: 'Hi {{name}}', body_markdown: '**{{name}}**, _see_ this' },
    });
    const h = jobHarness(
      theJob,
      contactOf({
        name: { value: 'a_b*c', source: 'item' },
        email: { value: 'asha@example.com', source: 'user' },
      }),
    );
    await runEmailForJob(theJob, h.deps);
    expect(h.client.sent[0]!.variables).toEqual({ subject: 'Hi a_b*c', body: 'a_b*c, see this' });
  });

  it('sends a fallback for a subject or body that is empty after substitution', async () => {
    const theJob = job({ content: { subject: '{{name}}', body_markdown: '{{phone}}' } });
    const h = jobHarness(
      theJob,
      contactOf({ email: { value: 'asha@example.com', source: 'user' } }),
    );
    await runEmailForJob(theJob, h.deps);
    expect(h.client.sent[0]!.variables).toEqual({ subject: '(no subject)', body: '—' });
  });

  it.each([
    [
      'a caller refusal',
      refusal(422, 'template_variable_missing', 'caller'),
      'ns_template_variable_missing',
    ],
    ['a 400', refusal(400, 'validation_failed'), 'ns_validation_failed'],
    ['a 413', refusal(413, 'http_413'), 'ns_http_413'],
  ])('fails the item for good on %s', async (_case, answer, reason) => {
    const theJob = job();
    const h = jobHarness(theJob, {}, { attempt: 1, maxAttempts: 5 });
    h.client.enqueue(answer);
    await runEmailForJob(theJob, h.deps);
    expect(h.itemMarks).toEqual([{ itemId: 'item-1', status: 'failed', err: reason }]);
  });

  it('fails an address notification-service would reject without sending it', async () => {
    const theJob = job();
    const h = jobHarness(theJob, contactOf({ email: { value: 'not-an-address', source: 'user' } }));
    await runEmailForJob(theJob, h.deps);
    expect(h.client.sent).toHaveLength(0);
    expect(h.itemMarks).toEqual([
      { itemId: 'item-1', status: 'failed', err: 'ns_invalid_recipient' },
    ]);
  });

  it.each([
    ['403', refusal(403, 'forbidden')],
    ['a 404 from a wrong endpoint', refusal(404, 'http_404')],
    ['a configuration 422', refusal(422, 'template_not_found', 'configuration')],
    ['a Keycloak refusal', err(new NotifyTokenRefusedError(401))],
  ])('throws on %s, sends no one else and fails no item', async (_case, answer) => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob, {}, { attempt: 1, maxAttempts: 5 });
    h.deps.config.emailSendConcurrency = 1;
    h.client.enqueue(answer);

    await expect(runEmailForJob(theJob, h.deps)).rejects.toBeInstanceOf(ConfigError);
    expect(h.client.sent).toHaveLength(1);
    expect(h.itemMarks).toEqual([]);
  });

  it('leaves an item open and retries the job when there is no verdict', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {}, { attempt: 1, maxAttempts: 5 });
    h.client.enqueue(unavailable, unavailable);

    await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(/transiently/);
    expect(h.itemMarks).toEqual([]);
    expect(h.logs.info).toContainEqual(
      expect.objectContaining({ item_id: 'item-1', notify_result: 'unknown' }),
    );
  });

  it('marks the item sent when the retry gets the replay of an earlier accepted send', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {}, { attempt: 1, maxAttempts: 5 });
    h.client.enqueue(
      err(new NotifyTransportError('timeout')),
      err(new NotifyTransportError('timeout')),
      ok({
        ok: true,
        status: 200,
        body: { notification_event_id: 'evt-first', correlation_id: 'c' },
      }),
    );

    await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(/transiently/);
    await runEmailForJob(theJob, { ...h.deps, attempt: { attempt: 2, maxAttempts: 5 } });

    // Every attempt carried the same key, so NS answered 200 with the first send's id.
    expect(new Set(h.client.sent.map((e) => e.idempotency_key))).toEqual(
      new Set(['aggregator:campaign:job-1:item-1']),
    );
    expect(h.itemMarks).toEqual([{ itemId: 'item-1', status: 'sent', ref: 'evt-first' }]);
  });

  describe('when notification-service goes down part-way, at concurrency 2', () => {
    /** Holds item `b`'s send until item `a` has had its no-verdict answers. */
    class SlowSecondRecipient extends NotificationClientFake {
      override async send(event: NotifyEvent) {
        if (event.idempotency_key?.endsWith(':b')) {
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return super.send(event);
      }
    }

    function downPartWay(attempt: number) {
      const theJob = job({
        items: ['a', 'b', 'c', 'd'].map((id) => pendingItem(id)),
      });
      const h = jobHarness(theJob, {}, { attempt, maxAttempts: 5 });
      const client = new SlowSecondRecipient();
      client.enqueue(unavailable, unavailable);
      h.deps.email = {
        fetchDecryptedProfiles: h.deps.email!.fetchDecryptedProfiles,
        notify: { client, budgetMs: SEND_BUDGET_MS },
      };
      h.deps.config.emailSendConcurrency = 2;
      const keys = () => client.sent.map((e) => e.idempotency_key?.split(':').at(-1));
      return { theJob, h, keys };
    }

    it('lets the send in flight finish and starts no new recipient', async () => {
      const { theJob, h, keys } = downPartWay(1);

      await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(/transiently/);
      expect(keys()).toEqual(['a', 'a', 'b']);
      expect(h.itemMarks).toEqual([{ itemId: 'b', status: 'sent', ref: 'fake-event-3' }]);
    });

    it('still sends every recipient on the last attempt', async () => {
      const { theJob, h, keys } = downPartWay(5);

      await runEmailForJob(theJob, h.deps);
      expect(keys()).toEqual(['a', 'a', 'c', 'd', 'b']);
      expect(h.itemMarks).toContainEqual({
        itemId: 'a',
        status: 'failed',
        err: 'ns_outcome_unknown',
      });
      expect(h.itemMarks.filter((m) => m.status === 'sent')).toHaveLength(3);
    });
  });

  it('throws as a configuration refusal and fails no item when the settings are not set', async () => {
    const theJob = job({ items: [pendingItem('a'), pendingItem('b')] });
    const h = jobHarness(theJob, {}, { attempt: 1, maxAttempts: 5 });
    h.deps.email = {
      fetchDecryptedProfiles: h.deps.email!.fetchDecryptedProfiles,
      notify: { client: new DisabledNotificationClient(), budgetMs: SEND_BUDGET_MS },
    };
    h.deps.config.emailSendConcurrency = 1;

    await expect(runEmailForJob(theJob, h.deps)).rejects.toThrow(
      'notification-service refused the campaign email: not_configured',
    );
    expect(h.itemMarks).toEqual([]);
  });

  it('fails the item with ns_outcome_unknown on the last attempt', async () => {
    const theJob = job();
    const h = jobHarness(theJob, {}, { attempt: 5, maxAttempts: 5 });
    h.client.enqueue(unavailable, unavailable);

    await runEmailForJob(theJob, h.deps);
    expect(h.itemMarks).toEqual([
      { itemId: 'item-1', status: 'failed', err: 'ns_outcome_unknown' },
    ]);
  });

  it('never logs the address, the subject or the body', async () => {
    const theJob = job();
    const h = jobHarness(theJob);
    await runEmailForJob(theJob, h.deps);
    const serialized = JSON.stringify([...h.logs.info, ...h.logs.warn, ...h.logs.error]);
    expect(serialized).not.toContain('asha@example.com');
    expect(serialized).not.toContain('Asha');
    expect(serialized).toContain('fake-event-1');
  });
});
