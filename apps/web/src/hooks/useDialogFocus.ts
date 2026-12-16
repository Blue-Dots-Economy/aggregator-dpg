'use client';

import { useEffect, useRef, type RefObject } from 'react';

/**
 * Keeps keyboard focus in an open modal dialog.
 *
 * Moves focus to `initialFocus` on open, closes on Escape, keeps Tab inside the dialog's
 * enabled buttons, and gives focus back to where it was on close.
 *
 * @param open - Whether the dialog is open.
 * @param dialogRef - The dialog element.
 * @param initialFocus - The element to focus on open.
 * @param onClose - Called on Escape.
 */
export function useDialogFocus(
  open: boolean,
  dialogRef: RefObject<HTMLElement | null>,
  initialFocus: RefObject<HTMLElement | null>,
  onClose: () => void,
): void {
  const closeRef = useRef(onClose);
  closeRef.current = onClose;

  useEffect(() => {
    if (!open) return;
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    initialFocus.current?.focus();
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        closeRef.current();
        return;
      }
      if (e.key !== 'Tab') return;
      const items = dialogRef.current?.querySelectorAll<HTMLElement>('button:not([disabled])');
      if (!items || items.length === 0) return;
      const first = items[0]!;
      const last = items[items.length - 1]!;
      if (e.shiftKey && document.activeElement === first) {
        e.preventDefault();
        last.focus();
      } else if (!e.shiftKey && document.activeElement === last) {
        e.preventDefault();
        first.focus();
      }
    };
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('keydown', onKey);
      before?.focus();
    };
  }, [open, dialogRef, initialFocus]);
}
