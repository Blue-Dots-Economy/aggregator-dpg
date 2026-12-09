import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent } from '@testing-library/react';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string, values?: Record<string, number>) =>
    values ? `${key}:${values.count}` : key,
}));

import { VerificationTabs } from '@/components/verification/VerificationTabs';

describe('<VerificationTabs />', () => {
  it('shows the counts and reports the picked tab', () => {
    const onChange = vi.fn();
    render(
      <VerificationTabs
        value="all"
        counts={{ needs_review: 3, verified: 7 }}
        onChange={onChange}
      />,
    );
    expect(screen.getByText('tab_verified:7')).toBeInTheDocument();
    fireEvent.click(screen.getByText('tab_needs_review:3'));
    expect(onChange).toHaveBeenCalledWith('needs_review');
  });
});
