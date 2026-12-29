import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next-intl', () => ({ useTranslations: () => (key: string) => key }));

import { VerifyButton } from '@/components/verification/VerifyButton';
import type { RowVerification } from '@/lib/row-verification';

const pending: { verification: RowVerification } = {
  verification: {
    status: 'pending',
    can_verify: true,
    changed_fields: [],
    fields_to_check_again: [],
  },
};

const verifyButton = () => screen.getByRole('button', { name: 'verify' });

describe('<VerifyButton />', () => {
  it('opens the popup for one Verify-able profile, with no tooltip', () => {
    const onVerify = vi.fn();
    render(<VerifyButton revoke={false} selected={[pending]} onVerify={onVerify} />);
    expect(verifyButton()).toHaveAttribute('aria-disabled', 'false');
    expect(verifyButton()).not.toHaveAttribute('aria-describedby');
    fireEvent.pointerEnter(verifyButton());
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(verifyButton());
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('describes the button with the reason and has no native title', () => {
    render(<VerifyButton revoke={false} selected={[]} onVerify={vi.fn()} />);
    const tooltip = screen.getByText('block_none_selected');
    expect(tooltip).toHaveAttribute('role', 'tooltip');
    expect(verifyButton()).toHaveAttribute('aria-describedby', tooltip.id);
    expect(verifyButton()).not.toHaveAttribute('title');
    expect(tooltip).toHaveClass('hidden');
  });

  it('shows the reason at once on hover and hides it on leave', () => {
    render(<VerifyButton revoke={false} selected={[]} onVerify={vi.fn()} />);
    fireEvent.pointerEnter(verifyButton());
    expect(screen.getByRole('tooltip')).toHaveClass('block');
    fireEvent.pointerLeave(verifyButton());
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveClass('hidden');
  });

  it('shows the reason on keyboard focus and closes on Escape', () => {
    render(<VerifyButton revoke={false} selected={[]} onVerify={vi.fn()} />);
    fireEvent.focus(verifyButton());
    expect(screen.getByRole('tooltip')).toHaveClass('block');
    fireEvent.keyDown(verifyButton(), { key: 'Escape' });
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveClass('hidden');
  });

  it('shows a new reason after Escape hid the old one', () => {
    const { rerender } = render(<VerifyButton revoke={false} selected={[]} onVerify={vi.fn()} />);
    fireEvent.focus(verifyButton());
    fireEvent.keyDown(verifyButton(), { key: 'Escape' });
    rerender(<VerifyButton revoke={false} selected={[pending, pending]} onVerify={vi.fn()} />);
    expect(screen.getByRole('tooltip')).toHaveTextContent('block_many_selected');
  });

  it('shows why on tap instead of verifying', () => {
    const onVerify = vi.fn();
    render(<VerifyButton revoke={false} selected={[]} onVerify={onVerify} />);
    fireEvent.click(verifyButton());
    expect(onVerify).not.toHaveBeenCalled();
    expect(screen.getByRole('tooltip')).toHaveTextContent('block_none_selected');
  });

  it('drops a tapped reason once the selection changes', () => {
    const { rerender } = render(<VerifyButton revoke={false} selected={[]} onVerify={vi.fn()} />);
    fireEvent.click(verifyButton());
    rerender(<VerifyButton revoke={false} selected={[pending, pending]} onVerify={vi.fn()} />);
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveClass('hidden');
  });

  it('says a selected draft must go live first', () => {
    render(
      <VerifyButton
        revoke={false}
        selected={[
          {
            verification: { ...pending.verification, can_verify: false },
            lifecycle_status: 'draft',
          },
        ]}
        onVerify={vi.fn()}
      />,
    );
    fireEvent.click(verifyButton());
    expect(screen.getByRole('tooltip')).toHaveTextContent('not_verifiable_draft');
  });

  it('reads Verify for a fully Verified profile outside the Verified tab and opens the popup', () => {
    const onVerify = vi.fn();
    render(
      <VerifyButton
        revoke={false}
        selected={[
          {
            verification: {
              ...pending.verification,
              status: 'verified',
              can_verify: false,
              can_revoke: true,
            },
          },
        ]}
        onVerify={onVerify}
      />,
    );
    expect(screen.queryByRole('button', { name: 'revoke' })).toBeNull();
    expect(verifyButton()).toHaveAttribute('aria-disabled', 'false');
    expect(verifyButton()).not.toHaveClass('text-rose-600');
    fireEvent.click(verifyButton());
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('lets a Verified draft be opened from Verify', () => {
    const onVerify = vi.fn();
    render(
      <VerifyButton
        revoke={false}
        selected={[
          {
            verification: { ...pending.verification, status: 'verified', can_verify: false },
            lifecycle_status: 'draft',
          },
        ]}
        onVerify={onVerify}
      />,
    );
    expect(verifyButton()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(verifyButton());
    expect(onVerify).toHaveBeenCalledTimes(1);
    expect(screen.queryByRole('tooltip')).toBeNull();
  });

  it('keeps Verify but opens the popup for a Pending draft with a tick to remove', () => {
    const onVerify = vi.fn();
    render(
      <VerifyButton
        revoke={false}
        selected={[
          {
            verification: { ...pending.verification, can_verify: false, can_revoke: true },
            lifecycle_status: 'draft',
          },
        ]}
        onVerify={onVerify}
      />,
    );
    expect(verifyButton()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(verifyButton());
    expect(onVerify).toHaveBeenCalledTimes(1);
  });

  it('blocks a Pending draft with nothing to remove', () => {
    const onVerify = vi.fn();
    render(
      <VerifyButton
        revoke={false}
        selected={[
          {
            verification: { ...pending.verification, can_verify: false, can_revoke: false },
            lifecycle_status: 'draft',
          },
        ]}
        onVerify={onVerify}
      />,
    );
    fireEvent.click(verifyButton());
    expect(onVerify).not.toHaveBeenCalled();
    expect(screen.getByRole('tooltip')).toHaveTextContent('not_verifiable_draft');
  });

  it('reads Revoke in the Verified tab, with Revoke hints, until exactly one profile is selected', () => {
    const onVerify = vi.fn();
    const verified = { verification: { ...pending.verification, status: 'verified' as const } };
    const { rerender } = render(<VerifyButton revoke selected={[]} onVerify={onVerify} />);
    const revoke = () => screen.getByRole('button', { name: 'revoke' });
    expect(revoke()).toHaveAttribute('aria-disabled', 'true');
    expect(revoke()).toHaveClass('text-rose-600');
    fireEvent.click(revoke());
    expect(screen.getByRole('tooltip')).toHaveTextContent('block_none_selected_revoke');
    rerender(<VerifyButton revoke selected={[verified, verified]} onVerify={onVerify} />);
    expect(revoke()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByRole('tooltip', { hidden: true })).toHaveTextContent(
      'block_many_selected_revoke',
    );
    rerender(<VerifyButton revoke selected={[verified]} onVerify={onVerify} />);
    expect(revoke()).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(revoke());
    expect(onVerify).toHaveBeenCalledTimes(1);
  });
});
