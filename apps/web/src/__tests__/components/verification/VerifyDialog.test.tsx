import { describe, it, expect, vi, beforeEach } from 'vitest';
import { screen, fireEvent, waitFor } from '@testing-library/react';
import { renderWithProviders } from '../../test-utils';

const { screenCall, verifyCall } = vi.hoisted(() => ({
  screenCall: vi.fn(),
  verifyCall: vi.fn(),
}));

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));
vi.mock('@/services/verification.service', () => ({
  verificationService: { screen: screenCall, verify: verifyCall },
}));

import { VerifyDialog } from '@/components/verification/VerifyDialog';
import { HttpError } from '@/services/http';
import type { VerificationScreen } from '@/services/verification.service';

const pending: VerificationScreen = {
  item_id: 'item-1',
  values: { name: 'Asha', phone: '+919800000000', skills: ['welding', 'driving'] },
  status: 'pending',
  required: ['name', 'phone', 'email'],
  optional: ['skills'],
  missing_required: [],
  changed_fields: [],
  fields_to_check_again: [],
  verified_by: null,
  verified_by_name: null,
  verified_at: null,
  review_version: 'rv-1',
};

function open(onClose = vi.fn(), fieldLabels?: Record<string, string>) {
  renderWithProviders(
    <>
      <button type="button">Opener</button>
      <VerifyDialog
        itemId="item-1"
        name="Asha"
        initials="AS"
        typeLabel="Seeker"
        lifecycle="live"
        rowStatus="pending"
        fieldLabels={fieldLabels}
        onClose={onClose}
      />
    </>,
  );
  return onClose;
}

beforeEach(() => {
  screenCall.mockReset();
  verifyCall.mockReset();
});

describe('<VerifyDialog />', () => {
  it('renders nothing without a profile', () => {
    renderWithProviders(
      <VerifyDialog
        itemId={null}
        name=""
        initials=""
        typeLabel=""
        lifecycle={undefined}
        rowStatus={undefined}
        onClose={vi.fn()}
      />,
    );
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screenCall).not.toHaveBeenCalled();
  });

  it('shows the fields and verifies what was shown', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockResolvedValue({ status: 'verified', verified_at: '2026-12-09T10:00:00Z' });
    const onClose = open();
    expect(screen.getByText('loading')).toBeInTheDocument();
    expect(await screen.findByText('welding, driving')).toBeInTheDocument();
    expect(screen.getByText('status_pending')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'verify' }));
    expect(await screen.findByText('success')).toBeInTheDocument();
    expect(verifyCall).toHaveBeenCalledWith('item-1', 'rv-1');
    expect(screen.queryByRole('button', { name: 'verify' })).toBeNull();
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(onClose).toHaveBeenCalledWith(true);
  });

  it('shows the header, the check hint and Cancel for a pending profile', async () => {
    screenCall.mockResolvedValue(pending);
    open();
    const dialog = screen.getByRole('dialog', { name: 'Asha' });
    expect(dialog).toHaveTextContent('AS');
    expect(dialog).toHaveTextContent('item-1');
    expect(dialog).toHaveTextContent('Seeker');
    expect(dialog).toHaveTextContent('live');
    expect(await screen.findByText('check_hint')).toBeInTheDocument();
    expect(screen.getByText('required')).toBeInTheDocument();
    expect(screen.getByText('optional')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'cancel' })).toBeInTheDocument();
    expect(screen.queryByLabelText('status_verified')).toBeNull();
  });

  it('marks missing, changed and new fields and blocks Verify while one is missing', async () => {
    screenCall.mockResolvedValue({
      ...pending,
      missing_required: ['email'],
      changed_fields: ['phone'],
      fields_to_check_again: ['skills'],
    });
    open();
    expect(await screen.findByText('cannot_verify_missing:Email')).toBeInTheDocument();
    expect(screen.getByText('row_changed:Phone')).toBeInTheDocument();
    expect(screen.getByText('row_new_detail:Skills')).toBeInTheDocument();
    expect(screen.getByText('not_added')).toBeInTheDocument();
    expect(screen.getByText('tag_changed')).toBeInTheDocument();
    expect(screen.getByText('tag_new')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'verify' })).toBeDisabled();
    expect(screen.queryByRole('button', { name: 'cancel' })).toBeNull();
  });

  it('names fields by their schema title, and by their key when a field has none', async () => {
    screenCall.mockResolvedValue({
      ...pending,
      missing_required: ['email'],
      changed_fields: ['phone'],
      fields_to_check_again: ['skills'],
    });
    open(vi.fn(), { name: 'Full Name', phone: 'Mobile Number', skills: 'Key Skills' });
    expect(await screen.findByText('cannot_verify_missing:Email')).toBeInTheDocument();
    expect(screen.getByText('Full Name')).toBeInTheDocument();
    expect(screen.getByText('Mobile Number')).toBeInTheDocument();
    expect(screen.getByText('Key Skills')).toBeInTheDocument();
    expect(screen.getByText('row_changed:Mobile Number')).toBeInTheDocument();
    expect(screen.getByText('row_new_detail:Key Skills')).toBeInTheDocument();
  });

  it('shows who verified and allows a new detail to be checked', async () => {
    screenCall.mockResolvedValue({
      ...pending,
      status: 'verified',
      verified_by_name: 'Sahayak Trust',
      verified_at: '2026-12-01T10:00:00Z',
      fields_to_check_again: ['skills'],
    });
    open();
    expect(await screen.findByText(/^verified_by:Sahayak Trust\|/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'verify' })).toBeEnabled();
    expect(screen.getAllByLabelText('status_verified')).toHaveLength(2);
  });

  it('says nothing is new on a verified profile and offers only Close', async () => {
    screenCall.mockResolvedValue({ ...pending, status: 'verified', verified_at: null });
    open();
    expect(
      await screen.findByText('nothing_new:verified_by:your_organisation|'),
    ).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'verify' })).toBeNull();
    expect(screen.getAllByRole('button', { name: 'close' })).toHaveLength(2);
  });

  it('blocks Verify when the profile cannot be signed', async () => {
    screenCall.mockResolvedValue({ ...pending, review_version: null });
    open();
    await screen.findByText('welding, driving');
    expect(screen.getByRole('button', { name: 'verify' })).toBeDisabled();
  });

  it.each([
    ['DETAILS_CHANGED', 'error_details_changed'],
    ['PRECONDITION_FAILED', 'error_details_changed'],
    ['ISSUER_NOT_REGISTERED', 'error_issuer_not_registered'],
    ['MISSING_REQUIRED', 'error_missing_required'],
    ['NOTHING_TO_CHECK', 'error_nothing_to_check'],
    ['NOT_VERIFIABLE', 'error_not_verifiable'],
    ['VERIFICATION_UNAVAILABLE', 'error_unavailable'],
  ])('explains a %s refusal', async (code, text) => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockRejectedValue(new HttpError(409, code));
    open();
    await screen.findByText('welding, driving');
    fireEvent.click(screen.getByRole('button', { name: 'verify' }));
    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it('reads an unknown failure as try again', async () => {
    screenCall.mockResolvedValue(pending);
    verifyCall.mockRejectedValue(new Error('offline'));
    open();
    await screen.findByText('welding, driving');
    fireEvent.click(screen.getByRole('button', { name: 'verify' }));
    expect(await screen.findByText('error_unavailable')).toBeInTheDocument();
  });

  it('says when the profile cannot be loaded', async () => {
    screenCall.mockRejectedValue(new HttpError(503));
    open();
    expect(await screen.findByText('load_failed')).toBeInTheDocument();
  });

  it('closes on Escape and on the close button, and keeps Tab inside', async () => {
    screenCall.mockResolvedValue(pending);
    const onClose = open();
    const close = screen.getByRole('button', { name: 'close' });
    expect(close).toHaveFocus();
    const verify = await screen.findByRole('button', { name: 'verify' });
    await waitFor(() => expect(verify).toBeEnabled());
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });
    expect(verify).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Tab' });
    expect(close).toHaveFocus();
    fireEvent.keyDown(document, { key: 'Enter' });
    fireEvent.keyDown(document, { key: 'Escape' });
    fireEvent.click(close);
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onClose).toHaveBeenLastCalledWith(false);
  });
});
