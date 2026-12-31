/**
 * Unit tests for InviteForm.
 *
 * Covers: the single-org line and the multi-org select, turning typed and
 * pasted text into chips (dedupe, invalid marking, removal), optional names,
 * the one-line result with a reason per status, invalid addresses blocking the
 * send, the per-send cap, the help panel with its
 * limits, a plain message for each kind of failure, and switching the chosen organisation.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { NextIntlClientProvider } from 'next-intl';
import messages from '@/i18n/messages/en.json';
import hiMessages from '@/i18n/messages/hi.json';
import { fillTerms } from '@/i18n/terms';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

import { InviteForm, parseRecipients } from '@/components/console/InviteForm';
import { chooseOption } from '@/__tests__/test-utils';

const term = (key: string): string => fillTerms(`[[${key}]]`, 'en');

const orgs = [
  { id: 'org-1', name: 'First Org' },
  { id: 'org-2', name: 'Second Org' },
];

function renderForm(list = orgs) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <InviteForm orgs={list} />
    </NextIntlClientProvider>,
  );
}

const respond = (body: unknown, status: number) =>
  vi.fn(async () => new Response(JSON.stringify(body), { status }));

const emailBox = () => screen.getByLabelText(messages.console.invite.recipients);

/** Types `text` and presses Enter, as a user adding addresses would. */
function typeAddresses(text: string) {
  fireEvent.change(emailBox(), { target: { value: text } });
  fireEvent.keyDown(emailBox(), { key: 'Enter' });
}

const sendButton = () => screen.getByRole('button', { name: /^Send/ });

describe('parseRecipients', () => {
  it('splits on commas, semicolons, spaces and new lines, lower-cases and dedupes', () => {
    const got = parseRecipients('A@x.org, b@x.org;\nb@x.org  a@x.org', []);
    expect(got.map((r) => r.email)).toEqual(['a@x.org', 'b@x.org']);
  });

  it('skips addresses already in the list and marks invalid ones', () => {
    const got = parseRecipients('a@x.org not-an-email', [
      { email: 'a@x.org', name: '', valid: true },
    ]);
    expect(got).toEqual([{ email: 'not-an-email', name: '', valid: false }]);
  });
});

describe('<InviteForm />', () => {
  const original = global.fetch;
  beforeEach(() => vi.clearAllMocks());
  afterEach(() => {
    global.fetch = original;
  });

  it('shows the organisation as text when there is only one', () => {
    renderForm([orgs[0]!]);
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.getByText('Inviting to')).toBeInTheDocument();
    expect(screen.getByText('First Org')).toBeInTheDocument();
  });

  it('shows the three team-member capabilities ticked and locked, and the Team Member role', () => {
    renderForm([orgs[0]!]);
    const copy = messages.console.invite.user;
    for (const label of [copy.can_participants, copy.can_export, copy.can_pii]) {
      const box = screen.getByRole('checkbox', { name: label });
      expect(box).toBeChecked();
      expect(box).toBeDisabled();
    }
    expect(screen.getAllByRole('checkbox')).toHaveLength(3);
    expect(screen.getByText(`Role: ${copy.role_default}`)).toBeInTheDocument();
    const role = screen.getByLabelText(messages.console.invite.org.role_label);
    expect(role).toHaveTextContent(copy.role_default);
    // Plain text, so it cannot be focused or typed into.
    expect(role.tagName).toBe('P');
  });

  it('shows a select defaulting to the first organisation when there are several', async () => {
    renderForm();
    expect(screen.getByText(term('Org'))).toBeInTheDocument();
    expect(screen.getByRole('combobox')).toHaveTextContent('First Org');
    fireEvent.click(screen.getByRole('combobox'));
    expect(await screen.findByRole('option', { name: 'Second Org' })).toBeInTheDocument();
  });

  it('turns typed text into chips, flags invalid ones and lets a chip be removed', () => {
    renderForm();
    typeAddresses('a@x.org, not-an-email');
    // One remove button on the chip, one on the name row.
    expect(screen.getAllByRole('button', { name: 'Remove a@x.org' })).toHaveLength(2);
    expect(screen.getByText(/1 invalid email. Fix or remove before sending./)).toBeInTheDocument();
    expect(screen.getByText('Fix the highlighted emails to continue.')).toBeInTheDocument();
    expect(emailBox()).toHaveAttribute('aria-invalid', 'true');
    expect(sendButton()).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'Remove not-an-email' }));
    expect(screen.queryByText(/invalid email/)).not.toBeInTheDocument();
    expect(sendButton()).toHaveTextContent('Send 1 invite');
    expect(sendButton()).toBeEnabled();
  });

  it('removes every invalid address at once', () => {
    renderForm();
    typeAddresses('a@x.org bad1 bad2');
    expect(screen.getByText(/2 invalid emails/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Remove them' }));
    expect(screen.queryByText(/invalid email/)).not.toBeInTheDocument();
    expect(sendButton()).toHaveTextContent('Send 1 invite');
  });

  it('moves the last chip back into the box on Backspace so it can be corrected', () => {
    renderForm();
    typeAddresses('typo@x.or');
    fireEvent.keyDown(emailBox(), { key: 'Backspace' });
    expect(emailBox()).toHaveValue('typo@x.or');
    expect(screen.queryByRole('button', { name: 'Remove typo@x.or' })).not.toBeInTheDocument();
  });

  it('keeps the name when a chip is moved back into the box and added again', () => {
    renderForm();
    typeAddresses('asha@x.og');
    fireEvent.change(screen.getByLabelText('Name for asha@x.og'), { target: { value: 'Asha' } });
    fireEvent.keyDown(emailBox(), { key: 'Backspace' });
    typeAddresses('asha@x.org');
    expect(screen.getByLabelText('Name for asha@x.org')).toHaveValue('Asha');
  });

  it('keeps the name when a chip is double-clicked to fix it', () => {
    renderForm();
    typeAddresses('ravi@x.og');
    fireEvent.change(screen.getByLabelText('Name for ravi@x.og'), { target: { value: 'Ravi' } });
    // The chip comes first; the names list shows the address again.
    fireEvent.doubleClick(screen.getAllByText('ravi@x.og')[0]!);
    typeAddresses('ravi@x.org');
    expect(screen.getByLabelText('Name for ravi@x.org')).toHaveValue('Ravi');
  });

  it('drops the kept name once the box is emptied, so another address does not get it', () => {
    renderForm();
    typeAddresses('asha@x.og');
    fireEvent.change(screen.getByLabelText('Name for asha@x.og'), { target: { value: 'Asha' } });
    fireEvent.keyDown(emailBox(), { key: 'Backspace' });
    fireEvent.change(emailBox(), { target: { value: '' } });
    typeAddresses('ravi@x.org');
    expect(screen.getByLabelText('Name for ravi@x.org')).toHaveValue('');
  });

  it('asks before the page is reloaded or closed only while emails are unsent', () => {
    const unloadBlocked = () => {
      const ev = new Event('beforeunload', { cancelable: true });
      window.dispatchEvent(ev);
      return ev.defaultPrevented;
    };
    renderForm();
    expect(unloadBlocked()).toBe(false);
    typeAddresses('a@x.org');
    expect(unloadBlocked()).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: 'Clear all' }));
    expect(unloadBlocked()).toBe(false);
  });

  it('asks for an address before anything is added, and says so under the box on Send', () => {
    global.fetch = vi.fn() as never;
    renderForm();
    expect(screen.getByText('Add at least one email to continue.')).toBeInTheDocument();
    expect(sendButton()).toBeEnabled();
    fireEvent.click(sendButton());
    expect(
      screen.getByText(`${messages.console.invite.recipients} is required.`),
    ).toBeInTheDocument();
    expect(emailBox()).toHaveAttribute('aria-invalid', 'true');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('adds every address in pasted text', () => {
    renderForm();
    fireEvent.paste(emailBox(), {
      clipboardData: { getData: () => 'a@x.org\nb@x.org\nc@x.org' },
    });
    expect(sendButton()).toHaveTextContent('Send 3 invites');
  });

  it('does not call the API when nothing valid was entered', () => {
    global.fetch = respond({}, 200) as never;
    renderForm();
    typeAddresses('nope');
    fireEvent.click(sendButton());
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('sends valid addresses with their names and shows a one-line result', async () => {
    global.fetch = respond(
      {
        sent: 2,
        resent: 1,
        invalid: [{ email: 'dup@x.org', reason: 'duplicate_in_batch' }],
        existing: [
          { email: 'known@x.org', status: 'active' },
          { email: 'gone@x.org', status: 'inactive' },
        ],
      },
      200,
    ) as never;
    renderForm();
    typeAddresses('a@x.org b@x.org');
    fireEvent.change(screen.getByLabelText('Name for a@x.org'), { target: { value: ' Asha ' } });
    fireEvent.click(sendButton());

    await waitFor(() => expect(screen.getByText('3 invites sent')).toBeInTheDocument());
    const line = screen.getByText(/^Not sent:/);
    expect(line).toHaveTextContent(`known@x.org (already a ${term('user')} here)`);
    expect(line).toHaveTextContent('gone@x.org (previously rejected)');
    expect(line).toHaveTextContent('dup@x.org (listed twice)');
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/console/user/invite',
      expect.objectContaining({
        method: 'POST',
        body: JSON.stringify({
          org_id: 'org-1',
          recipients: [{ email: 'a@x.org', name: 'Asha' }, { email: 'b@x.org' }],
        }),
      }),
    );
    // The list clears for the next batch, without asking for an address again.
    expect(screen.queryByLabelText('Name for a@x.org')).not.toBeInTheDocument();
    expect(screen.queryByText(/is required\./)).toBeNull();
  });

  it('lists invites whose email was not sent, so the inviter sends them again', async () => {
    global.fetch = respond(
      { sent: 3, resent: 0, not_emailed: 2, invalid: [], existing: [] },
      200,
    ) as never;
    renderForm();
    typeAddresses('a@x.org b@x.org c@x.org d@x.org e@x.org');
    fireEvent.click(sendButton());

    await waitFor(() => expect(screen.getByText('3 invites sent')).toBeInTheDocument());
    expect(screen.getByText(/^Not sent:/)).toHaveTextContent(
      "Not sent: 2 invites (created, but their emails couldn't be sent; send them again)",
    );
  });

  it('shows no not-sent line when the API omits not_emailed', async () => {
    global.fetch = respond({ sent: 1, resent: 0, invalid: [], existing: [] }, 200) as never;
    renderForm();
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('1 invite sent')).toBeInTheDocument());
    expect(screen.queryByText(/^Not sent:/)).toBeNull();
  });

  it('sends text still in the box without pressing Enter first', async () => {
    global.fetch = respond({ sent: 1, resent: 0, invalid: [], existing: [] }, 200) as never;
    renderForm();
    fireEvent.change(emailBox(), { target: { value: 'late@x.org' } });
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('1 invite sent')).toBeInTheDocument());
    expect(global.fetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({
        body: JSON.stringify({ org_id: 'org-1', recipients: [{ email: 'late@x.org' }] }),
      }),
    );
  });

  it('explains the steps and shows the configured limits beside the form', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={orgs} maxRecipients={5} />
      </NextIntlClientProvider>,
    );
    const help = screen.getByRole('complementary', { name: 'How it works' });
    expect(help).toHaveTextContent('You send the invite');
    expect(help).toHaveTextContent('They open the link and fill in the registration form.');
    expect(help).toHaveTextContent(
      `They sign in with the code we email them and are added to ${term('Users')}. No approval is needed.`,
    );
    expect(help).toHaveTextContent('Invite up to 5 in one go');
  });

  it('links to the coordinators list only when the page passes a link', () => {
    const { unmount } = renderForm();
    expect(screen.queryByRole('link', { name: term('Users') })).not.toBeInTheDocument();
    unmount();
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={orgs} coordinatorsHref="/console/coordinators" />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('link', { name: term('Users') })).toHaveAttribute(
      'href',
      '/console/coordinators',
    );
  });

  it('says how many can be invited in one go, with no running count', () => {
    renderForm();
    // Said once, in the side card; nothing beside the email box.
    expect(screen.getAllByText('Invite up to 10 in one go')).toHaveLength(1);
    typeAddresses('a@x.org');
    expect(screen.queryByText(/\d+ of \d+/)).not.toBeInTheDocument();
  });

  it('shows no pop-up when the list is exactly full', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={orgs} maxRecipients={2} />
      </NextIntlClientProvider>,
    );
    typeAddresses('a@x.org b@x.org');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(emailBox()).toBeEnabled();
  });

  it('renders in Hindi when the Hindi catalogue is active', () => {
    render(
      <NextIntlClientProvider locale="hi" messages={hiMessages}>
        <InviteForm orgs={[orgs[0]!]} />
      </NextIntlClientProvider>,
    );
    expect(screen.getByRole('complementary', { name: 'यह कैसे काम करता है' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /आमंत्रण भेजें/ })).toBeInTheDocument();
  });

  it('keeps the first addresses up to the cap, leaves the rest in the box and explains', () => {
    global.fetch = respond({}, 200) as never;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={orgs} maxRecipients={2} />
      </NextIntlClientProvider>,
    );
    typeAddresses('a@x.org b@x.org c@x.org d@x.org');
    const dialog = screen.getByRole('dialog', { name: 'Too many emails' });
    expect(dialog).toHaveTextContent(
      "You've added the most you can send at once (2). 2 more emails were not added and are still in the box. Send these invites, then add the rest.",
    );
    expect(within(dialog).getAllByRole('button')).toHaveLength(1);
    fireEvent.click(within(dialog).getByRole('button', { name: 'OK' }));
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Remove c@x.org' })).not.toBeInTheDocument();
    expect(sendButton()).toHaveTextContent('Send 2 invites');
    expect(emailBox()).toHaveValue('c@x.org, d@x.org');
    // Leaving the box while the list is full keeps the text and opens nothing.
    fireEvent.blur(emailBox());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(emailBox()).toHaveValue('c@x.org, d@x.org');
    expect(global.fetch).not.toHaveBeenCalled();
  });

  it('shows the pop-up when one more address is typed into a full list', () => {
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={orgs} maxRecipients={2} />
      </NextIntlClientProvider>,
    );
    typeAddresses('a@x.org b@x.org');
    typeAddresses('c@x.org');
    expect(screen.getByRole('dialog', { name: 'Too many emails' })).toHaveTextContent(
      '1 more email was not added',
    );
  });

  it('sends the addresses that fit and leaves the rest in the box', async () => {
    global.fetch = respond({ sent: 2, resent: 0, invalid: [], existing: [] }, 200) as never;
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm orgs={[orgs[0]!]} maxRecipients={2} />
      </NextIntlClientProvider>,
    );
    typeAddresses('a@x.org b@x.org c@x.org');
    fireEvent.click(screen.getByRole('button', { name: 'OK' }));
    expect(emailBox()).toHaveValue('c@x.org');

    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('2 invites sent')).toBeInTheDocument());
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(global.fetch).toHaveBeenCalledTimes(1);
    const body = JSON.parse(
      (vi.mocked(global.fetch).mock.calls[0]![1] as RequestInit).body as string,
    ) as { recipients: Array<{ email: string }> };
    expect(body.recipients.map((r) => r.email)).toEqual(['a@x.org', 'b@x.org']);
    expect(emailBox()).toHaveValue('c@x.org');
  });

  it('clears the previous result once the list is edited', async () => {
    global.fetch = respond({ sent: 1, resent: 0, invalid: [], existing: [] }, 200) as never;
    renderForm();
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('1 invite sent')).toBeInTheDocument());
    typeAddresses('b@x.org');
    expect(screen.queryByText('1 invite sent')).not.toBeInTheDocument();
  });

  it('falls back to the API message when the API cap is lower than the form knew', async () => {
    global.fetch = respond(
      { error: { code: 'SCHEMA_VALIDATION', fields: { field: 'recipients' } } },
      400,
    ) as never;
    renderForm();
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(messages.console.invite.too_many);
    // The addresses stay so the user can split them.
    expect(screen.getByLabelText('Name for a@x.org')).toBeInTheDocument();
  });

  it.each([
    [500, 'server'],
    [503, 'server'],
    [400, 'invalid'],
    [401, 'signed_out'],
    [403, 'forbidden'],
    [404, 'org_unavailable'],
    [409, 'org_unavailable'],
    [429, 'rate_limited'],
    [418, 'generic'],
  ] as const)(
    'shows a plain message for a %i failure and keeps the emails',
    async (status, key) => {
      global.fetch = respond({ error: { code: 'ANY' } }, status) as never;
      renderForm();
      typeAddresses('a@x.org');
      fireEvent.click(sendButton());
      expect(await screen.findByRole('alert')).toHaveTextContent(
        messages.console.invite.error[key],
      );
      expect(screen.getByLabelText('Name for a@x.org')).toBeInTheDocument();
    },
  );

  it('says the reply could not be read when an OK body does not match', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    global.fetch = respond({ sent: 1 }, 200) as never;
    renderForm();
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      messages.console.invite.error.response_shape,
    );
    // The invites may have gone out: the list is cleared so a click does not resend them.
    expect(screen.queryByLabelText('Name for a@x.org')).toBeNull();
    expect(refresh).toHaveBeenCalled();
  });

  it('says the server could not be reached when the request fails', async () => {
    global.fetch = vi.fn().mockRejectedValue(new TypeError('Failed to fetch')) as never;
    renderForm();
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(
      messages.console.invite.error.network,
    );
  });

  it('posts to the chosen organisation after switching the select', async () => {
    global.fetch = respond({ sent: 1, resent: 0, invalid: [], existing: [] }, 200) as never;
    renderForm();
    await chooseOption(screen.getByRole('combobox'), 'Second Org');
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(global.fetch).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({
          body: JSON.stringify({ org_id: 'org-2', recipients: [{ email: 'a@x.org' }] }),
        }),
      ),
    );
  });

  it('says why nothing is sent when there are no organisations', () => {
    global.fetch = vi.fn() as never;
    renderForm([]);
    typeAddresses('a@x.org');
    fireEvent.click(sendButton());
    expect(screen.getByRole('alert')).toHaveTextContent(
      messages.console.invite.error.org_unavailable,
    );
    expect(global.fetch).not.toHaveBeenCalled();
  });
});

describe('<InviteForm target org />', () => {
  const original = global.fetch;
  afterEach(() => {
    global.fetch = original;
  });

  function renderOrgForm() {
    return render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <InviteForm
          orgs={[{ id: 'parent-1', name: 'Parent Org' }]}
          coordinatorsHref="/console/orgs"
          target={{ kind: 'org', roleLabel: 'Lead Partner' }}
        />
      </NextIntlClientProvider>,
    );
  }

  it('shows both permissions ticked and locked, and the role from the instance', () => {
    renderOrgForm();
    for (const box of screen.getAllByRole('checkbox')) {
      expect(box).toBeChecked();
      expect(box).toBeDisabled();
    }
    expect(screen.getByLabelText('Role')).toHaveTextContent('Lead Partner');
    expect(screen.getByText('Role: Lead Partner')).toBeInTheDocument();
    expect(screen.getByText(`Onboard ${term('Orgs')}`)).toBeInTheDocument();
  });

  it('sends the invites to the org invite route under the parent', async () => {
    global.fetch = respond({ sent: 1, resent: 0, invalid: [], existing: [] }, 200) as never;
    renderOrgForm();
    typeAddresses('child@x.org');
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('1 invite sent')).toBeInTheDocument());
    expect(global.fetch).toHaveBeenCalledWith(
      '/api/console/org/invite',
      expect.objectContaining({
        body: JSON.stringify({ parent_id: 'parent-1', recipients: [{ email: 'child@x.org' }] }),
      }),
    );
  });

  it('says when the parent cannot take more organisations', async () => {
    global.fetch = respond({ error: { code: 'ORG_DEPTH_LIMIT' } }, 409) as never;
    renderOrgForm();
    typeAddresses('child@x.org');
    fireEvent.click(sendButton());
    await waitFor(() =>
      expect(
        screen.getByText(`This ${term('org')} cannot take more ${term('orgs')} under it.`),
      ).toBeInTheDocument(),
    );
  });
});

describe('InviteForm org picker label', () => {
  it('labels the picker with text, never a raw message key, when there are several orgs', () => {
    renderForm();
    expect(screen.getByText(term('Org'))).toBeInTheDocument();
    expect(screen.queryByText('console.invite.org')).toBeNull();
  });
});
