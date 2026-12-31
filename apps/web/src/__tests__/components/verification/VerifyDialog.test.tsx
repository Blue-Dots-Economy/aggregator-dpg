import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor, cleanup } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils';

const { screenCall, verifyCall } = vi.hoisted(() => ({
  screenCall: vi.fn(),
  verifyCall: vi.fn(),
}));

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));
vi.mock('@/services/verification.service', () => ({
  verificationService: { screen: screenCall, verify: verifyCall },
}));

import { VerifyDialog } from '@/components/verification/VerifyDialog';
import { HttpError } from '@/services/http';
import type { VerificationScreen } from '@/services/verification.service';

type FieldStates = VerificationScreen['fields'];

function screenOf(fields: FieldStates, over: Partial<VerificationScreen> = {}): VerificationScreen {
  const required = Object.keys(fields).filter((f) => fields[f]?.required);
  return {
    item_id: 'item-1',
    values: { name: 'Asha', phone: '+919800000000', dob: '2000-01-01', skills: ['welding'] },
    status: 'pending',
    required,
    optional: Object.keys(fields).filter((f) => !fields[f]?.required),
    missing_required: [],
    changed_fields: [],
    fields_to_check_again: [],
    verified_by: null,
    verified_by_name: null,
    verified_at: null,
    review_version: 'rv-1',
    fields,
    needs_review: true,
    required_verified: required.filter((f) => fields[f]?.state === 'verified').length,
    required_total: required.length,
    signed_at: null,
    ...over,
  };
}

const notChecked = (required = true) => ({ state: 'not_checked' as const, required });
const verified = (required = true) => ({ state: 'verified' as const, required });

const pending = screenOf({
  name: verified(),
  phone: notChecked(),
  dob: notChecked(),
  skills: notChecked(false),
});

const allVerified = screenOf(
  { name: verified(), phone: verified(), dob: verified(), skills: verified(false) },
  { status: 'verified', verified_by_name: 'Sahayak Trust', signed_at: '2026-12-01T10:00:00Z' },
);

const saved = (over: Record<string, unknown> = {}) => ({
  status: 'pending',
  verified_at: '2026-12-09T10:00:00Z',
  signed: false,
  signed_at: null,
  verified_fields: ['name', 'phone'],
  ...over,
});

function open(
  fieldLabels?: Record<string, string>,
  lifecycle: 'live' | 'draft' = 'live',
  revoke = false,
) {
  const onClose = vi.fn();
  const onSaved = vi.fn();
  renderWithProviders(
    <>
      <button type="button">Opener</button>
      <VerifyDialog
        itemId="item-1"
        name="Asha"
        initials="AS"
        typeLabel="Seeker"
        lifecycle={lifecycle}
        rowStatus="pending"
        revoke={revoke}
        fieldLabels={fieldLabels}
        onClose={onClose}
        onSaved={onSaved}
      />
    </>,
  );
  return { onClose, onSaved };
}

const save = () => screen.getByRole('button', { name: /^(save_|verify$)/ });

beforeEach(() => {
  screenCall.mockReset();
  verifyCall.mockReset();
});

describe('<VerifyDialog />', () => {
  it('shows the header, each detail tag and the progress of a Pending profile', async () => {
    screenCall.mockResolvedValue(pending);
    open();
    const dialog = screen.getByRole('dialog', { name: 'Asha' });
    expect(dialog).toHaveTextContent('AS');
    expect(dialog).toHaveTextContent('item-1');
    expect(dialog).toHaveTextContent('Seeker');
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(await screen.findByText('progress:1|3')).toBeInTheDocument();
    expect(screen.getByText('required')).toBeInTheDocument();
    expect(screen.getByText('optional')).toBeInTheDocument();
    expect(screen.getByText('tag_verified')).toBeInTheDocument();
    expect(screen.getAllByText('tag_not_checked')).toHaveLength(3);
    expect(screen.getByText('hint_start')).toBeInTheDocument();
    expect(save()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'cancel' })).toBeInTheDocument();
  });

  it('saves a part-way tick, keeps the profile Pending and says how many are left', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockResolvedValue(saved());
    const { onSaved } = open({ phone: 'Mobile Number', dob: 'Date of Birth' });
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
    expect(screen.getByText('tag_will_verify')).toBeInTheDocument();
    expect(screen.getByText(/result_stays_pending:Date of Birth\|1/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'save_verify:1' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_stays_pending:2|3'));
    expect(verifyCall).toHaveBeenCalledWith('item-1', {
      verify: ['phone'],
      revoke: [],
      reviewVersion: 'rv-1',
      idempotencyKey: expect.any(String),
    });
  });

  it('undoes a tick before saving', async () => {
    screenCall.mockResolvedValue(pending);
    open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
    fireEvent.click(screen.getByRole('button', { name: /^action_undo_verify_field:/ }));
    expect(screen.queryByText('tag_will_verify')).toBeNull();
    expect(save()).toBeDisabled();
  });

  it('ticks all filled details and verifies the profile', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockResolvedValue(
      saved({
        status: 'verified',
        signed: true,
        verified_fields: ['dob', 'name', 'phone', 'skills'],
      }),
    );
    const { onSaved } = open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getByRole('button', { name: 'tick_all' }));
    expect(screen.queryByRole('button', { name: 'tick_all' })).toBeNull();
    expect(screen.getByText('result_becomes_verified')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'save_verify:3' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_now_verified:Asha'));
    expect(verifyCall.mock.calls[0]?.[1]).toMatchObject({ verify: ['dob', 'phone', 'skills'] });
  });

  it('can verify a Pending profile whose required details are all ticked, with no change', async () => {
    screenCall.mockResolvedValue(
      screenOf({ name: verified(), phone: verified(), skills: notChecked(false) }),
    );
    open();
    expect(await screen.findByText('result_becomes_verified')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'verify' })).toBeEnabled();
  });

  it('says every detail is verified and leaves nothing to save', async () => {
    screenCall.mockResolvedValue(allVerified);
    open();
    expect(await screen.findByText('hint_all_verified')).toBeInTheDocument();
    expect(screen.getByText(/^verified_by:Sahayak Trust\|/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'verify' })).toBeDisabled();
    expect(screen.getAllByRole('button', { name: /^action_remove_field:/ })).toHaveLength(4);
    expect(screen.queryByRole('button', { name: /^action_verify_field:/ })).not.toBeInTheDocument();
  });

  it('removes an optional tick and keeps the profile Verified', async () => {
    screenCall.mockResolvedValue(allVerified);
    verifyCall.mockResolvedValue(
      saved({ status: 'verified', signed: true, verified_fields: ['dob', 'name', 'phone'] }),
    );
    const { onSaved } = open();
    await screen.findByText('hint_all_verified');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[3]!);
    expect(screen.getByText('tag_will_remove')).toBeInTheDocument();
    expect(screen.getByText('result_stays_verified')).toBeInTheDocument();
    expect(screen.getByText('result_removed_not_checked:1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'save_remove:1' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_stays_verified'));
    expect(verifyCall.mock.calls[0]?.[1]).toMatchObject({ verify: [], revoke: ['skills'] });
  });

  it('removes a required tick, which sends the profile back to Pending', async () => {
    screenCall.mockResolvedValue(allVerified);
    verifyCall.mockResolvedValue(saved({ verified_fields: ['dob', 'phone', 'skills'] }));
    const { onSaved } = open();
    await screen.findByText('hint_all_verified');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[0]!);
    expect(screen.getByText('result_back_to_pending')).toBeInTheDocument();
    expect(screen.getByText('result_others_keep')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /^action_undo_remove_field:/ }));
    expect(screen.getByText('hint_all_verified')).toBeInTheDocument();
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'save_remove:1' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_back_to_pending:Asha'));
  });

  it('on a Verified draft, removes a tick but blocks new ticks', async () => {
    screenCall.mockResolvedValue(
      screenOf(
        {
          name: verified(),
          phone: verified(),
          dob: { state: 'check_again', required: true },
          skills: notChecked(false),
        },
        { status: 'verified' },
      ),
    );
    verifyCall.mockResolvedValue(saved({ verified_fields: ['name'] }));
    const { onSaved } = open(undefined, 'draft');
    expect(await screen.findByText('hint_draft')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'tick_all' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^action_verify_field:/ })).not.toBeInTheDocument();
    const blocked = screen.getAllByRole('button', { name: 'not_verifiable_draft' });
    expect(blocked).toHaveLength(1);
    blocked.forEach((button) => expect(button).toBeDisabled());
    expect(screen.getByRole('button', { name: 'action_remove_field:Dob' })).toBeEnabled();
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[1]!);
    fireEvent.click(screen.getByRole('button', { name: 'save_remove:1' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_back_to_pending:Asha'));
    expect(verifyCall.mock.calls[0]?.[1]).toMatchObject({ verify: [], revoke: ['phone'] });
  });

  it('only removes ticks when opened from Revoke, with the Revoke wording', async () => {
    screenCall.mockResolvedValue(
      screenOf(
        { name: verified(), phone: verified(), dob: verified(), skills: notChecked(false) },
        { status: 'verified' },
      ),
    );
    verifyCall.mockResolvedValue(saved({ verified_fields: ['name', 'dob'] }));
    const { onSaved } = open(undefined, 'live', true);
    expect(await screen.findByText('hint_revoke')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'tick_all' })).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^action_verify_field:/ })).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'tick_use_verify' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'revoke' })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'revoke' })).toHaveClass('text-rose-600');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[1]!);
    expect(screen.getByRole('button', { name: 'save_remove:1' })).toHaveClass('text-rose-600');
    fireEvent.click(screen.getByRole('button', { name: 'save_remove:1' }));
    await waitFor(() => expect(onSaved).toHaveBeenCalledWith('toast_back_to_pending:Asha'));
    expect(verifyCall.mock.calls[0]?.[1]).toMatchObject({ verify: [], revoke: ['phone'] });
  });

  it('gives a detail never filled in the not-added reason on a draft and from Revoke', async () => {
    const draftScreen = screenOf(
      {
        name: verified(),
        phone: verified(),
        dob: verified(),
        skills: { state: 'not_added', required: false },
      },
      { status: 'verified' },
    );
    screenCall.mockResolvedValue(draftScreen);
    open(undefined, 'draft');
    await screen.findByText('hint_draft');
    expect(screen.getByRole('button', { name: 'action_not_added' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'not_verifiable_draft' })).not.toBeInTheDocument();
    cleanup();
    open(undefined, 'live', true);
    await screen.findByText('hint_revoke');
    expect(screen.getByRole('button', { name: 'action_not_added' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'tick_use_verify' })).not.toBeInTheDocument();
  });

  it('tells a draft with no tick only that it is a draft', async () => {
    screenCall.mockResolvedValue(
      screenOf({
        name: notChecked(),
        phone: notChecked(),
        dob: { state: 'not_added', required: true },
        skills: notChecked(false),
      }),
    );
    open(undefined, 'draft');
    expect(await screen.findByText('hint_draft_no_ticks')).toBeInTheDocument();
    expect(screen.queryByText('hint_draft')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^action_remove_field:/ })).not.toBeInTheDocument();
  });

  it('names both counts when a save ticks and removes', async () => {
    screenCall.mockResolvedValue(
      screenOf(
        { name: verified(), phone: verified(), skills: notChecked(false), dob: verified(false) },
        { status: 'verified' },
      ),
    );
    open();
    await screen.findByText('tag_new');
    fireEvent.click(screen.getByRole('button', { name: /^action_verify_field:/ }));
    fireEvent.click(screen.getAllByRole('button', { name: /^action_remove_field:/ })[2]!);
    expect(screen.getByRole('button', { name: 'save_verify_remove:1|1' })).toBeEnabled();
    expect(screen.getByRole('button', { name: 'save_verify_remove:1|1' })).not.toHaveClass(
      'text-rose-600',
    );
  });

  it('tags a changed detail and a missing one, and blocks a tick on the missing one', async () => {
    screenCall.mockResolvedValue(
      screenOf({
        name: { state: 'check_again', required: true },
        email: { state: 'not_added', required: true },
        skills: { state: 'not_added', required: false },
      }),
    );
    open({ email: 'Email Address' });
    expect(await screen.findByText('tag_check_again')).toBeInTheDocument();
    expect(screen.getAllByText('not_added').length).toBeGreaterThanOrEqual(2);
    for (const b of screen.getAllByRole('button', { name: 'action_not_added' })) {
      expect(b).toBeDisabled();
    }
    fireEvent.click(screen.getByRole('button', { name: /^action_verify_field:/ }));
    expect(screen.getByText(/result_waits_for_participant:Email Address/)).toBeInTheDocument();
    expect(screen.queryByText(/result_stays_pending/)).toBeNull();
  });

  it('names the detail in each button label, and keeps the short hover text', async () => {
    screenCall.mockResolvedValue(pending);
    open({ name: 'Full Name', phone: 'Mobile Number' });
    await screen.findByText('progress:1|3');
    const remove = screen.getByRole('button', { name: 'action_remove_field:Full Name' });
    expect(remove).toHaveAttribute('title', 'action_remove');
    const verify = screen.getByRole('button', { name: 'action_verify_field:Mobile Number' });
    expect(verify).toHaveAttribute('title', 'action_verify');
    fireEvent.click(verify);
    fireEvent.click(remove);
    expect(
      screen.getByRole('button', { name: 'action_undo_verify_field:Mobile Number' }),
    ).toHaveAttribute('title', 'action_undo_verify');
    expect(
      screen.getByRole('button', { name: 'action_undo_remove_field:Full Name' }),
    ).toHaveAttribute('title', 'action_undo_remove');
  });

  it('offers both a tick and a tick removal on a detail to check again', async () => {
    screenCall.mockResolvedValue(
      screenOf({ name: { state: 'check_again', required: true }, phone: verified() }),
    );
    verifyCall.mockResolvedValue(saved({ verified_fields: ['phone'] }));
    open();
    expect(await screen.findByText('tag_check_again')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'action_verify_field:Name' })).toBeEnabled();
    fireEvent.click(screen.getByRole('button', { name: 'action_remove_field:Name' }));
    expect(screen.getByText('tag_will_remove')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'save_remove:1' }));
    await waitFor(() => expect(verifyCall).toHaveBeenCalled());
    expect(verifyCall.mock.calls[0]?.[1]).toMatchObject({ verify: [], revoke: ['name'] });
  });

  it('only offers the tick removal on a detail to check again when opened from Revoke', async () => {
    screenCall.mockResolvedValue(
      screenOf(
        { name: { state: 'check_again', required: true }, phone: verified() },
        { status: 'verified' },
      ),
    );
    open(undefined, 'live', true);
    expect(await screen.findByText('tag_check_again')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^action_verify_field:/ })).toBeNull();
    expect(screen.getByRole('button', { name: 'action_remove_field:Name' })).toBeEnabled();
  });

  it('tells a draft whose only tick waits for a check that ticks can be removed', async () => {
    screenCall.mockResolvedValue(
      screenOf({ name: { state: 'check_again', required: true }, phone: notChecked() }),
    );
    open(undefined, 'draft');
    expect(await screen.findByText('hint_draft')).toBeInTheDocument();
    expect(screen.queryByText('hint_draft_no_ticks')).toBeNull();
  });

  it('names the details left to tick apart from those the participant has to add', async () => {
    screenCall.mockResolvedValue(
      screenOf({
        name: notChecked(),
        phone: notChecked(),
        email: { state: 'not_added', required: true },
      }),
    );
    open({ email: 'Email Address' });
    await screen.findByText('progress:0|3');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
    expect(screen.getByText(/result_stays_pending:Phone\|1/)).toBeInTheDocument();
    expect(screen.getByText('result_participant_adds:Email Address')).toBeInTheDocument();
  });

  it('sends the same retry key when the same save is retried, and a new one for a new save', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockRejectedValueOnce(new HttpError(503, 'VERIFICATION_UNAVAILABLE'));
    verifyCall.mockRejectedValueOnce(new HttpError(503, 'VERIFICATION_UNAVAILABLE'));
    verifyCall.mockResolvedValue(saved());
    open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'save_verify:1' }));
    expect(await screen.findByText('error_unavailable')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'save_verify:1' }));
    await waitFor(() => expect(verifyCall).toHaveBeenCalledTimes(2));
    await screen.findByText('error_unavailable');
    fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
    fireEvent.click(screen.getByRole('button', { name: 'save_verify:2' }));
    await waitFor(() => expect(verifyCall).toHaveBeenCalledTimes(3));
    const keys = verifyCall.mock.calls.map((c) => c[1].idempotencyKey);
    expect(keys[0]).toBe(keys[1]);
    expect(keys[2]).not.toBe(keys[0]);
  });

  it.each(['DETAILS_CHANGED', 'PRECONDITION_FAILED', 'MISSING_VALUE'])(
    'reloads the profile and clears the ticks on %s',
    async (code) => {
      screenCall.mockResolvedValue(pending);
      verifyCall.mockRejectedValue(new HttpError(409, code));
      open();
      await screen.findByText('progress:1|3');
      fireEvent.click(screen.getAllByRole('button', { name: /^action_verify_field:/ })[0]!);
      fireEvent.click(screen.getByRole('button', { name: 'save_verify:1' }));
      expect(await screen.findByText('error_details_changed')).toBeInTheDocument();
      expect(
        screen.getAllByRole('status').some((r) => r.textContent === 'error_details_changed'),
      ).toBe(true);
      await waitFor(() => expect(screenCall).toHaveBeenCalledTimes(2));
      expect(screen.queryByText('tag_will_verify')).toBeNull();
      expect(screen.getByText('hint_start')).toBeInTheDocument();
    },
  );

  it.each([
    ['ISSUER_NOT_REGISTERED', 'error_issuer_not_registered'],
    ['NOT_VERIFIABLE', 'error_not_verifiable'],
    ['REQUEST_IN_PROGRESS', 'error_in_progress'],
    ['VERIFICATION_UNAVAILABLE', 'error_unavailable'],
  ])('explains a %s refusal', async (code, text) => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockRejectedValue(new HttpError(409, code));
    open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getByRole('button', { name: 'tick_all' }));
    fireEvent.click(save());
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('reads an unknown failure as try again', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockRejectedValue(new Error('offline'));
    open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getByRole('button', { name: 'tick_all' }));
    fireEvent.click(save());
    expect(await screen.findByText('error_unavailable')).toBeInTheDocument();
  });

  it('says when the profile cannot be loaded, and offers only Close', async () => {
    screenCall.mockRejectedValue(new HttpError(503));
    open();
    expect(await screen.findByText('load_failed')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /^(save_|verify$)/ })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'close' })).toHaveLength(2);
  });

  it('blocks the save when the profile cannot be signed', async () => {
    screenCall.mockResolvedValue({ ...pending, review_version: null });
    open();
    await screen.findByText('progress:1|3');
    fireEvent.click(screen.getByRole('button', { name: 'tick_all' }));
    fireEvent.click(save());
    expect(verifyCall).not.toHaveBeenCalled();
  });

  it('closes on Escape and on the close button, and keeps Tab inside', async () => {
    screenCall.mockResolvedValue(allVerified);
    const { onClose } = open();
    const close = screen.getAllByRole('button', { name: 'close' })[0]!;
    expect(close).toHaveFocus();
    await screen.findByText('hint_all_verified');
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(screen.getByRole('button', { name: 'cancel' })).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
