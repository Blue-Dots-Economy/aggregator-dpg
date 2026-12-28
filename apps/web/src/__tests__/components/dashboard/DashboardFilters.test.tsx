import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, render, screen, fireEvent, within } from '@testing-library/react';
import { useState } from 'react';
import {
  DashboardFilters,
  NO_FILTERS,
  countActiveFilters,
  type DashboardFilterValue,
} from '@/components/dashboard/DashboardFilters';

vi.mock('next-intl', () => ({
  useTranslations: () => (key: string) => key,
}));

const CHOICES = [
  { value: 'new', label: 'New' },
  { value: 'at_risk', label: 'At Risk' },
];

function setWideScreen(wide: boolean) {
  vi.mocked(window.matchMedia).mockImplementation((query: string) => ({
    matches: wide,
    media: query,
    onchange: null,
    addListener: vi.fn(),
    removeListener: vi.fn(),
    addEventListener: vi.fn(),
    removeEventListener: vi.fn(),
    dispatchEvent: vi.fn(),
  }));
}

function placeButton(top: number, bottom: number, right: number) {
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
    top,
    bottom,
    right,
    left: right - 100,
    width: 100,
    height: bottom - top,
    x: right - 100,
    y: top,
    toJSON: () => ({}),
  });
}

function Harness({
  initial,
  onValue,
}: Readonly<{ initial: DashboardFilterValue; onValue: (v: DashboardFilterValue) => void }>) {
  const [value, setValue] = useState(initial);
  return (
    <DashboardFilters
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

function openPanel(initial: DashboardFilterValue = NO_FILTERS) {
  const onValue = vi.fn();
  render(<Harness initial={initial} onValue={onValue} />);
  fireEvent.click(screen.getByRole('button', { name: /^button/ }));
  return { panel: screen.getByRole('dialog', { name: 'title' }), onValue };
}

describe('<DashboardFilters />', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setWideScreen(false);
    document.body.style.overflow = '';
  });

  it('counts each chosen value and the date range as one', () => {
    expect(countActiveFilters(NO_FILTERS)).toBe(0);
    expect(
      countActiveFilters({
        statuses: ['new', 'active'],
        profileStatuses: ['live'],
        from: '2026-11-01',
        to: '',
      }),
    ).toBe(4);
    expect(countActiveFilters({ ...NO_FILTERS, from: '2026-11-01', to: '2026-11-30' })).toBe(1);
  });

  it('is a bottom sheet on a phone and locks the page scroll while open', () => {
    const { panel } = openPanel();
    expect(panel.getAttribute('style')).toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(within(panel).getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');
  });

  it('hangs under the button on a wide screen when there is room below', () => {
    setWideScreen(true);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    placeButton(100, 136, 1240);
    const { panel } = openPanel();
    expect(panel.style.top).toBe('144px');
    expect(panel.style.right).toBe('40px');
    expect(panel.style.maxHeight).toBe('560px');
    expect(panel.style.bottom).toBe('');
  });

  it('opens above the button when there is more room above, within the window', () => {
    setWideScreen(true);
    vi.spyOn(window, 'innerWidth', 'get').mockReturnValue(1280);
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(800);
    placeButton(700, 736, 1240);
    const { panel } = openPanel();
    expect(panel.style.bottom).toBe('108px');
    expect(panel.style.maxHeight).toBe('560px');
    expect(panel.style.top).toBe('');
  });

  it('applies each chip at once and keeps the panel open for more', () => {
    const { panel, onValue } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
    expect(onValue).toHaveBeenLastCalledWith({ ...NO_FILTERS, statuses: ['at_risk'] });
    fireEvent.click(within(panel).getByRole('button', { name: 'New' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'lifecycle_draft' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'lifecycle_live' }));
    expect(onValue).toHaveBeenLastCalledWith({
      ...NO_FILTERS,
      statuses: ['new', 'at_risk'],
      profileStatuses: ['live', 'draft'],
    });
    expect(screen.getByRole('dialog', { name: 'title' })).toBeInTheDocument();
    expect(within(panel).getByRole('button', { name: 'New' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    fireEvent.click(within(panel).getByRole('button', { name: 'lifecycle_draft' }));
    expect(onValue).toHaveBeenLastCalledWith({
      ...NO_FILTERS,
      statuses: ['new', 'at_risk'],
      profileStatuses: ['live'],
    });
    expect(within(panel).queryByRole('button', { name: 'apply' })).toBeNull();
  });

  it('applies a date only once it is a complete day in range', () => {
    const { panel, onValue } = openPanel({ ...NO_FILTERS, to: '2026-11-30' });
    const from = within(panel).getByLabelText('date_from');
    fireEvent.change(from, { target: { value: '0202-11-01' } });
    fireEvent.change(from, { target: { value: '2026-12-05' } });
    expect(onValue).not.toHaveBeenCalled();
    fireEvent.change(from, { target: { value: '2026-11-01' } });
    expect(onValue).toHaveBeenLastCalledWith({
      ...NO_FILTERS,
      from: '2026-11-01',
      to: '2026-11-30',
    });
    fireEvent.change(within(panel).getByLabelText('date_to'), { target: { value: '' } });
    expect(onValue).toHaveBeenLastCalledWith({ ...NO_FILTERS, from: '2026-11-01' });
  });

  it('clears every filter at once with Clear all', () => {
    const { panel, onValue } = openPanel({
      statuses: ['new'],
      profileStatuses: ['draft'],
      from: '2026-11-01',
      to: '',
    });
    fireEvent.click(within(panel).getByRole('button', { name: 'clear_all' }));
    expect(onValue).toHaveBeenLastCalledWith(NO_FILTERS);
    expect(within(panel).getByLabelText('date_from')).toHaveValue('');
    expect(within(panel).getByRole('button', { name: 'New' })).toHaveAttribute(
      'aria-pressed',
      'false',
    );
  });

  it('closes on Escape and on a tap outside, keeping what was applied', () => {
    const { panel, onValue } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'New' }));
    fireEvent.keyDown(document, { key: 'Escape' });
    expect(screen.queryByRole('dialog')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: /^button/ }));
    expect(
      within(screen.getByRole('dialog', { name: 'title' })).getByRole('button', { name: 'New' }),
    ).toHaveAttribute('aria-pressed', 'true');
    const backdrop = document.querySelector('button[aria-hidden="true"]');
    fireEvent.click(backdrop!);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onValue).toHaveBeenCalledTimes(1);
  });

  it('keeps both choices when two chips change before a render', () => {
    const { panel, onValue } = openPanel();
    const newChip = within(panel).getByRole('button', { name: 'New' });
    const atRisk = within(panel).getByRole('button', { name: 'At Risk' });
    act(() => {
      newChip.click();
      atRisk.click();
    });
    expect(onValue).toHaveBeenLastCalledWith({ ...NO_FILTERS, statuses: ['new', 'at_risk'] });
  });

  it('closes from the header × on a wide screen too, and gives focus back to the Filters button', () => {
    setWideScreen(true);
    const { panel } = openPanel();
    const filtersButton = screen.getByRole('button', { name: /^button/, hidden: true });
    fireEvent.click(within(panel).getByRole('button', { name: 'close' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(filtersButton).toHaveFocus();
  });

  it('closes on a second press of the Filters button', () => {
    openPanel();
    fireEvent.click(screen.getByRole('button', { name: 'button', hidden: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
  });
});
