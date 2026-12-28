import { describe, it, expect, vi } from 'vitest';
import { useState } from 'react';
import { render, screen, fireEvent } from '@testing-library/react';
import { AppliedFilters } from '@/components/dashboard/AppliedFilters';
import { NO_FILTERS, type DashboardFilterValue } from '@/lib/dashboard-url-filters';

vi.mock('next-intl', () => ({
  useLocale: () => 'en',
  useTranslations: () => (key: string, values?: Record<string, string>) =>
    values ? `${key}:${Object.values(values).join('|')}` : key,
}));

const CHOICES = [
  { value: 'new', label: 'New' },
  { value: 'active', label: 'Active' },
];

function Harness({
  initial,
  onValue,
}: Readonly<{ initial: DashboardFilterValue; onValue: (v: DashboardFilterValue) => void }>) {
  const [value, setValue] = useState(initial);
  return (
    <AppliedFilters
      value={value}
      statusChoices={CHOICES}
      onChange={(update) =>
        setValue((prev) => {
          const next = update(prev);
          onValue(next);
          return next;
        })
      }
    />
  );
}

const ALL: DashboardFilterValue = {
  statuses: ['new', 'active'],
  profileStatuses: ['live'],
  from: '2026-11-01',
  to: '2026-11-30',
};

describe('<AppliedFilters />', () => {
  it('shows nothing when no filter is applied', () => {
    const { container } = render(<Harness initial={NO_FILTERS} onValue={vi.fn()} />);
    expect(container).toBeEmptyDOMElement();
  });

  it('shows one chip per applied value, with the dates written out, then Clear all', () => {
    render(<Harness initial={ALL} onValue={vi.fn()} />);
    const group = screen.getByRole('group', { name: 'applied_filters' });
    expect(group).toHaveTextContent('New');
    expect(group).toHaveTextContent('Active');
    expect(group).toHaveTextContent('lifecycle_live');
    expect(group).toHaveTextContent('chip_from:Nov 1, 2026');
    expect(group).toHaveTextContent('chip_to:Nov 30, 2026');
    expect(screen.getAllByRole('button', { name: /^remove_filter:/ })).toHaveLength(5);
    expect(screen.getByRole('button', { name: 'clear_all' })).toBeInTheDocument();
  });

  it('removes just the value whose × is pressed', () => {
    const onValue = vi.fn();
    render(<Harness initial={ALL} onValue={onValue} />);
    fireEvent.click(screen.getByRole('button', { name: 'remove_filter:New' }));
    expect(onValue).toHaveBeenLastCalledWith({ ...ALL, statuses: ['active'] });
    fireEvent.click(screen.getByRole('button', { name: 'remove_filter:chip_from:Nov 1, 2026' }));
    expect(onValue).toHaveBeenLastCalledWith({ ...ALL, statuses: ['active'], from: '' });
    expect(screen.queryByText('New')).toBeNull();
  });

  it('removes every filter with Clear all', () => {
    const onValue = vi.fn();
    const { container } = render(<Harness initial={ALL} onValue={onValue} />);
    fireEvent.click(screen.getByRole('button', { name: 'clear_all' }));
    expect(onValue).toHaveBeenLastCalledWith(NO_FILTERS);
    expect(container).toBeEmptyDOMElement();
  });
});
