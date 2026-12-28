import { describe, it, expect, vi, afterEach } from 'vitest';
import { act, fireEvent, screen } from '@testing-library/react';
import { show } from './helpers';

import { CopyButton } from '@/components/console/exchange/CopyButton';

describe('CopyButton', () => {
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('copies the value, says "Copied", then goes quiet again', async () => {
    vi.useFakeTimers();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(<CopyButton value="abc" label="Copy the thing" />);
    const button = screen.getByRole('button', { name: 'Copy the thing' });
    await act(async () => {
      fireEvent.click(button);
    });
    expect(writeText).toHaveBeenCalledWith('abc');
    expect(screen.getByText('Copied')).toBeInTheDocument();
    act(() => {
      vi.advanceTimersByTime(1600);
    });
    expect(screen.queryByText('Copied')).toBeNull();
  });

  it('says nothing when the clipboard refuses', async () => {
    const writeText = vi.fn().mockRejectedValue(new Error('denied'));
    Object.defineProperty(navigator, 'clipboard', { value: { writeText }, configurable: true });
    show(<CopyButton value="abc" label="Copy the thing" />);
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Copy the thing' }));
    });
    expect(screen.queryByText('Copied')).toBeNull();
  });
});
