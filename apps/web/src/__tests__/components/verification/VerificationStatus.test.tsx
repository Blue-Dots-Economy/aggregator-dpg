import { describe, it, expect, vi } from 'vitest';
import { render, screen } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${values.fields}` : key,
}));

import { VerificationStatus } from '@/components/verification/VerificationStatus';

const base = { can_verify: true, changed_fields: [], fields_to_check_again: [] };

describe('<VerificationStatus />', () => {
  it('shows a pending profile with no note', () => {
    render(<VerificationStatus verification={{ ...base, status: 'pending' }} />);
    expect(screen.getByText('status_pending')).toBeInTheDocument();
    expect(screen.queryByText(/row_/)).toBeNull();
  });

  it('names the changed fields first', () => {
    render(
      <VerificationStatus
        verification={{
          ...base,
          status: 'pending',
          changed_fields: ['phone'],
          fields_to_check_again: ['email'],
        }}
      />,
    );
    expect(screen.getByText('row_changed:Phone')).toBeInTheDocument();
  });

  it('names a new detail on a verified profile', () => {
    render(
      <VerificationStatus
        verification={{ ...base, status: 'verified', fields_to_check_again: ['date_of_birth'] }}
      />,
    );
    expect(screen.getByText('status_verified')).toBeInTheDocument();
    expect(screen.getByText('row_new_detail:Date of birth')).toBeInTheDocument();
  });

  it('names the fields by their schema titles', () => {
    render(
      <VerificationStatus
        verification={{
          ...base,
          status: 'pending',
          changed_fields: ['workExperienceYearsConditional', 'phone'],
        }}
        fieldLabels={{ workExperienceYearsConditional: 'Years of Work Experience' }}
      />,
    );
    expect(screen.getByText('row_changed:Years of Work Experience, Phone')).toBeInTheDocument();
  });
});
