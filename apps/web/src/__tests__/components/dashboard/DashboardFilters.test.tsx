import { describe, it, expect, vi, afterEach } from 'vitest';
import { render, screen, fireEvent, within } from '@testing-library/react';
import {
  DashboardFilters,
  NO_FILTERS,
  countActiveFilters,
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

function openPanel(onApply = vi.fn()) {
  render(<DashboardFilters value={NO_FILTERS} statusChoices={CHOICES} onApply={onApply} />);
  fireEvent.click(screen.getByRole('button', { name: 'button' }));
  return { panel: screen.getByRole('dialog', { name: 'title' }), onApply };
}

describe('<DashboardFilters />', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    setWideScreen(false);
    document.body.style.overflow = '';
  });

  it('counts each filter once and the date range as one', () => {
    expect(countActiveFilters(NO_FILTERS)).toBe(0);
    expect(
      countActiveFilters({ status: 'new', profileStatus: 'live', from: '2026-11-01', to: '' }),
    ).toBe(3);
    expect(countActiveFilters({ ...NO_FILTERS, from: '2026-11-01', to: '2026-11-30' })).toBe(1);
  });

  it('is a bottom sheet on a phone and locks the page scroll while open', () => {
    const { panel } = openPanel();
    expect(panel.getAttribute('style')).toBeNull();
    expect(document.body.style.overflow).toBe('hidden');
    fireEvent.click(within(panel).getByRole('button', { name: 'cancel' }));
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

  it('applies only on Apply, with every choice made', () => {
    const { panel, onApply } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'At Risk' }));
    fireEvent.click(within(panel).getByRole('button', { name: 'lifecycle_draft' }));
    fireEvent.change(within(panel).getByLabelText('date_to'), { target: { value: '2026-12-01' } });
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(within(panel).getByRole('button', { name: 'apply' }));
    expect(onApply).toHaveBeenCalledWith({
      status: 'at_risk',
      profileStatus: 'draft',
      from: '',
      to: '2026-12-01',
    });
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closes on a second press of the Filters button without applying', () => {
    const { panel, onApply } = openPanel();
    fireEvent.click(within(panel).getByRole('button', { name: 'New' }));
    fireEvent.click(screen.getByRole('button', { name: 'button', hidden: true }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(onApply).not.toHaveBeenCalled();
  });
});
