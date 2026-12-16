'use client';

/**
 * A modal confirmation: a title, a sentence and two buttons, or one button
 * when there is nothing to cancel. Escape and Cancel close it. The confirm button gets focus on open, Tab stays inside
 * the dialog, and focus returns to where it was on close.
 */

import { useId, useRef } from 'react';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { Button } from './Button';
import { buttonClass } from './button-class';

export function ConfirmDialog({
  open,
  title,
  body,
  confirmLabel,
  cancelLabel,
  danger = false,
  busy = false,
  onConfirm,
  onCancel,
}: Readonly<{
  open: boolean;
  title: string;
  body: string;
  confirmLabel: string;
  /** Omitted for a message that only needs acknowledging: one button, which confirms. */
  cancelLabel?: string;
  /** Red confirm button, for an action that takes something away. */
  danger?: boolean;
  busy?: boolean;
  onConfirm: () => void;
  onCancel: () => void;
}>) {
  const titleId = useId();
  const bodyId = useId();
  const confirmRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useDialogFocus(open, dialogRef, confirmRef, onCancel);

  if (!open) return null;
  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[rgb(13_21_48/0.35)] p-5">
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        className="static m-0 w-[440px] max-w-full rounded-[16px] border-0 bg-(--bd-card) p-0 text-inherit shadow-2xl"
      >
        <div className="p-[22px]">
          <h3 id={titleId} className="font-display text-[17px] font-bold text-ink-900">
            {title}
          </h3>
          <p id={bodyId} className="mt-1.5 text-[13.5px] text-ink-500">
            {body}
          </p>
        </div>
        <div className="flex justify-end gap-2 border-t border-(--bd-border-soft) px-[22px] py-3.5">
          {cancelLabel ? (
            <Button kind="ghost" onClick={onCancel} disabled={busy}>
              {cancelLabel}
            </Button>
          ) : null}
          <button
            ref={confirmRef}
            type="button"
            className={buttonClass(danger ? 'danger' : 'primary')}
            onClick={onConfirm}
            disabled={busy}
          >
            {confirmLabel}
          </button>
        </div>
      </dialog>
    </div>
  );
}
