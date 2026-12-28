'use client';

/**
 * A read-only look at one saved mapping: its file address (with a copy
 * button), its format and its text. Escape and Close dismiss it; focus stays
 * inside while it is open.
 */

import { useId, useRef } from 'react';
import { useTranslations } from 'next-intl';
import { buttonClass } from '@/components/ui/button-class';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import type { ExchangeMappingContent } from '@/lib/exchange-schemas';
import { CopyButton } from './CopyButton';

/** What is known of the mapping being viewed. */
export type MappingView =
  | { kind: 'loading' }
  | { kind: 'ready'; mapping: ExchangeMappingContent }
  | { kind: 'error'; text: string };

/**
 * @param props.title - The dialog's title.
 * @param props.view - The mapping, while it is read, or why it cannot be.
 * @param props.onClose - Called on Close and Escape.
 */
export function MappingViewDialog({
  title,
  view,
  onClose,
}: Readonly<{ title: string; view: MappingView; onClose: () => void }>) {
  const t = useTranslations('console.exchange.flow');
  const titleId = useId();
  const closeRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  useDialogFocus(true, dialogRef, closeRef, onClose);

  return (
    <div className="fixed inset-0 z-50 grid place-items-center bg-[rgb(13_21_48/0.35)] p-5">
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="static m-0 flex max-h-[85vh] w-[720px] max-w-full flex-col rounded-[16px] border-0 bg-(--bd-card) p-0 text-inherit shadow-2xl"
      >
        <div className="min-h-0 flex-1 overflow-y-auto p-[22px]">
          <h3 id={titleId} className="font-display text-[17px] font-bold text-ink-900">
            {title}
          </h3>
          {view.kind === 'loading' ? (
            <p className="mt-3 text-[13.5px] text-ink-500">{t('view_loading')}</p>
          ) : null}
          {view.kind === 'error' ? (
            <p role="alert" className="mt-3 text-[13px] text-rose-700">
              {view.text}
            </p>
          ) : null}
          {view.kind === 'ready' ? (
            <div className="mt-3 flex flex-col gap-3">
              <div className="flex items-center gap-1 text-[12.5px] text-ink-500">
                <span className="rounded-full bg-ink-100 px-2 py-0.5 text-[11.5px] font-semibold text-ink-600">
                  {view.mapping.format.toUpperCase()}
                </span>
                <span title={view.mapping.url} className="min-w-0 truncate">
                  {view.mapping.url}
                </span>
                <CopyButton value={view.mapping.url} label={t('copy_link')} />
              </div>
              <pre
                // eslint-disable-next-line jsx-a11y/no-noninteractive-tabindex -- a scrollable region must be reachable by keyboard
                tabIndex={0}
                aria-label={t('view_content')}
                className="max-h-[50vh] overflow-auto rounded-lg bg-(--bd-bg) p-3 font-mono text-[12px] text-ink-800"
              >
                {view.mapping.content}
              </pre>
            </div>
          ) : null}
        </div>
        <div className="flex justify-end border-t border-(--bd-border-soft) px-[22px] py-3.5">
          <button ref={closeRef} type="button" className={buttonClass('ghost')} onClick={onClose}>
            {t('close')}
          </button>
        </div>
      </dialog>
    </div>
  );
}
