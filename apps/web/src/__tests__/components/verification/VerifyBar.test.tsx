import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

import { VerifyBar } from '@/components/verification/VerifyBar';
import type { RowVerification } from '@/lib/row-verification';

const pending: { verification: RowVerification } = {
  verification: {
    status: 'pending',
    can_verify: true,
    changed_fields: [],
    fields_to_check_again: [],
  },
};

describe('<VerifyBar />', () => {
  it('opens the popup for one Verify-able profile', () => {
    const onVerify = vi.fn();
    render(<VerifyBar selected={[pending]} onVerify={onVerify} />);
    const button = screen.getByRole('button', { name: 'verify' });
    expect(button).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(button);
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('shows why on tap instead of verifying', () => {
    const onVerify = vi.fn();
    render(<VerifyBar selected={[]} onVerify={onVerify} />);
    const button = screen.getByRole('button', { name: 'verify' });
    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).toHaveAttribute('title', 'block_none_selected');
    expect(screen.queryByText('block_none_selected')).toBeNull();
    fireEvent.click(button);
    expect(onVerify).not.toHaveBeenCalled();
    expect(screen.getByText('block_none_selected')).toBeInTheDocument();
  });

  it('drops a shown reason once the selection changes', () => {
    const { rerender } = render(<VerifyBar selected={[]} onVerify={vi.fn()} />);
    fireEvent.click(screen.getByRole('button', { name: 'verify' }));
    rerender(<VerifyBar selected={[pending, pending]} onVerify={vi.fn()} />);
    expect(screen.queryByText('block_none_selected')).toBeNull();
    expect(screen.queryByText('block_many_selected')).toBeNull();
  });

  it('says a selected draft must go live first', () => {
    render(
      <VerifyBar
        selected={[
          {
            verification: { ...pending.verification, can_verify: false },
            lifecycle_status: 'draft',
          },
        ]}
        onVerify={vi.fn()}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: 'verify' }));
    expect(screen.getByText('not_verifiable_draft')).toBeInTheDocument();
  });
});
