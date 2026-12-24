import { describe, it, expect, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { chooseOption } from '@/__tests__/test-utils';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

import { JoiningFilter, NO_JOINING_FILTER } from '@/components/dashboard/JoiningFilter';

describe('<JoiningFilter />', () => {
  it('reports each date and keeps the range in order', () => {
    const onChange = vi.fn();
    render(
      <JoiningFilter
        value={{ from: '2026-11-01', to: '2026-12-01', via: '' }}
        onChange={onChange}
      />,
    );
    const from = screen.getByLabelText('joined_from');
    const to = screen.getByLabelText('joined_to');
    expect(from).toHaveAttribute('max', '2026-12-01');
    expect(to).toHaveAttribute('min', '2026-11-01');
    fireEvent.change(from, { target: { value: '2026-10-15' } });
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-10-15', to: '2026-12-01', via: '' });
    fireEvent.change(to, { target: { value: '' } });
    expect(onChange).toHaveBeenLastCalledWith({ from: '2026-11-01', to: '', via: '' });
  });

  it('sets no bound on an open range', () => {
    render(<JoiningFilter value={NO_JOINING_FILTER} onChange={vi.fn()} />);
    expect(screen.getByLabelText('joined_from')).not.toHaveAttribute('max');
    expect(screen.getByLabelText('joined_to')).not.toHaveAttribute('min');
  });

  it('reports how they joined, and any way again', async () => {
    const onChange = vi.fn();
    const { rerender } = render(<JoiningFilter value={NO_JOINING_FILTER} onChange={onChange} />);
    const via = screen.getByRole('combobox', { name: 'joined_via_label' });
    expect(via).toHaveTextContent('joined_via_any');
    await chooseOption(via, 'joined_via_link');
    expect(onChange).toHaveBeenLastCalledWith({ from: '', to: '', via: 'link' });
    rerender(<JoiningFilter value={{ ...NO_JOINING_FILTER, via: 'bulk' }} onChange={onChange} />);
    expect(via).toHaveTextContent('joined_via_bulk');
    await chooseOption(via, 'joined_via_any');
    expect(onChange).toHaveBeenLastCalledWith(NO_JOINING_FILTER);
  });
});
