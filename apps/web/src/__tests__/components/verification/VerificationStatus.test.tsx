import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, unknown>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

import { VerificationStatus } from '@/components/verification/VerificationStatus';
import type { RowVerification } from '@/lib/row-verification';

const row = (over: Partial<RowVerification> = {}): RowVerification => ({
  status: 'pending',
  can_verify: true,
  changed_fields: [],
  fields_to_check_again: [],
  required_verified: 0,
  has_check_again: false,
  needs_review: true,
  verified_fields: [],
  ...over,
});

const FOUR = ['name', 'phone', 'dob', 'address'];

describe('<VerificationStatus />', () => {
  it('shows a Pending profile not checked yet, with its progress', () => {
    render(<VerificationStatus verification={row()} lifecycle="live" requiredFields={FOUR} />);
    expect(screen.getByText('status_pending')).toBeInTheDocument();
    expect(screen.getByText('progress:0|4')).toBeInTheDocument();
    expect(screen.getByText('note_not_checked_yet')).toBeInTheDocument();
  });

  it('shows a part-way Pending profile and caps the count at the total', () => {
    render(
      <VerificationStatus
        verification={row({ required_verified: 5, verified_fields: ['name'] })}
        lifecycle="live"
        requiredFields={FOUR}
      />,
    );
    expect(screen.getByText('progress:4|4')).toBeInTheDocument();
    expect(screen.getByText('note_to_check')).toBeInTheDocument();
  });

  it('shows no progress on a Verified profile, a draft, or with no required details', () => {
    const { rerender } = render(
      <VerificationStatus
        verification={row({ status: 'verified', needs_review: false })}
        lifecycle="live"
        requiredFields={FOUR}
      />,
    );
    expect(screen.getByText('status_verified')).toBeInTheDocument();
    expect(screen.queryByText(/^progress/)).toBeNull();
    expect(screen.queryByText(/^note_/)).toBeNull();

    rerender(<VerificationStatus verification={row()} lifecycle="draft" requiredFields={FOUR} />);
    expect(screen.queryByText(/^progress/)).toBeNull();
    expect(screen.getByText('note_draft')).toBeInTheDocument();

    rerender(<VerificationStatus verification={row()} lifecycle="live" requiredFields={[]} />);
    expect(screen.queryByText(/^progress/)).toBeNull();
  });

  it('asks to check again, and names a new detail on a Verified profile', () => {
    const { rerender } = render(
      <VerificationStatus
        verification={row({ has_check_again: true })}
        lifecycle="live"
        requiredFields={FOUR}
      />,
    );
    expect(screen.getByText('note_check_again')).toBeInTheDocument();
    rerender(
      <VerificationStatus
        verification={row({ status: 'verified' })}
        lifecycle="live"
        requiredFields={FOUR}
      />,
    );
    expect(screen.getByText('note_new_detail')).toBeInTheDocument();
  });
});
