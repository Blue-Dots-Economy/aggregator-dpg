'use client';

/**
 * The verify popup: one profile's fields, what is missing or new, and the Verify button.
 *
 * A bottom sheet on phones and a centred dialog from `sm` up. Escape and the close
 * button close it, Tab stays inside, and focus returns to where it was on close.
 */

import { useEffect, useId, useRef } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useLocale, useTranslations } from 'next-intl';
import { ShieldCheck, X } from 'lucide-react';
import { Button } from '../ui/Button';
import { HttpError } from '../../services/http';
import type { VerificationScreen } from '../../services/verification.service';
import { useVerificationScreen, useVerifyProfile } from '../../hooks/useVerification';
import { fieldLabel, formatFieldValue } from '../../lib/verification-fields';

/** API error codes the popup explains; anything else reads as "try again". */
const ERROR_KEYS: Record<string, string> = {
  DETAILS_CHANGED: 'error_details_changed',
  MISSING_REQUIRED: 'error_missing_required',
  NOTHING_TO_CHECK: 'error_nothing_to_check',
  NOT_VERIFIABLE: 'error_not_verifiable',
};

/** Picks the message for a failed Verify; a refused draft gets its own. */
function errorKey(code: string | undefined, isDraft: boolean): string {
  if (code === 'NOT_VERIFIABLE' && isDraft) return 'error_not_verifiable_draft';
  return ERROR_KEYS[code ?? ''] ?? 'error_unavailable';
}

/** Whether the screen as shown can be signed. */
function canVerify(screen: VerificationScreen): boolean {
  if (screen.review_version === null || screen.missing_required.length > 0) return false;
  return screen.status === 'pending' || screen.fields_to_check_again.length > 0;
}

export function VerifyDialog({
  itemId,
  name,
  isDraft,
  onClose,
}: Readonly<{
  /** The profile to show; `null` keeps the popup closed. */
  itemId: string | null;
  name: string;
  /** Whether the profile is still a draft, which Signals refuses to verify. */
  isDraft: boolean;
  onClose: () => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const screen = useVerificationScreen(itemId);
  const verify = useVerifyProfile();
  const open = itemId !== null;

  useDialogFocus(open, dialogRef, closeRef, onClose);

  useEffect(() => {
    if (!open) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, [open]);

  if (!open) return null;
  const data = screen.data;
  const errorCode = verify.error instanceof HttpError ? verify.error.code : undefined;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-black/55 p-0 sm:items-center sm:p-4">
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="static m-0 flex max-h-[92dvh] w-full max-w-none flex-col overflow-hidden rounded-t-[20px] border-0 bg-white p-0 text-inherit shadow-2xl sm:max-w-lg sm:rounded-2xl"
      >
        <div className="flex items-start gap-3 border-b border-(--bd-border) px-5 py-4">
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate font-display text-[16px] font-bold text-ink-900">
              {name}
            </h2>
            {data && <StatusLine screen={data} />}
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="grid h-11 w-11 shrink-0 place-items-center rounded-full text-ink-500 hover:bg-ink-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 text-[13px]">
          {screen.isPending && <p className="text-ink-500">{t('loading')}</p>}
          {screen.isError && <p className="text-rose-600">{t('load_failed')}</p>}
          {data && <ScreenBody screen={data} />}
        </div>

        <div className="flex flex-col gap-2 border-t border-(--bd-border) px-5 py-3 sm:flex-row sm:items-center">
          <p aria-live="polite" className="min-h-[1em] flex-1 text-[12.5px]">
            {verify.isSuccess && <span className="text-emerald-700">{t('success')}</span>}
            {verify.isError && (
              <span className="text-rose-600">{t(errorKey(errorCode, isDraft))}</span>
            )}
          </p>
          <Button
            kind="primary"
            icon={<ShieldCheck size={15} />}
            disabled={!data || !canVerify(data) || verify.isPending || verify.isSuccess}
            onClick={() => {
              if (data?.review_version && itemId) {
                verify.mutate({ itemId, reviewVersion: data.review_version });
              }
            }}
            className="min-h-11 w-full justify-center sm:w-auto"
          >
            {verify.isPending ? t('verifying') : t('verify')}
          </Button>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

function StatusLine({ screen }: Readonly<{ screen: VerificationScreen }>) {
  const t = useTranslations('dashboard.verify');
  const locale = useLocale();
  if (screen.status !== 'verified') {
    return <p className="mt-0.5 text-[12.5px] text-amber-700">{t('status_pending')}</p>;
  }
  const date = screen.verified_at
    ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(screen.verified_at))
    : '';
  return (
    <p className="mt-0.5 flex items-center gap-1 text-[12.5px] text-emerald-700">
      <ShieldCheck size={13} />
      {t('verified_by', { name: screen.verified_by_name ?? t('your_organisation'), date })}
    </p>
  );
}

function ScreenBody({ screen }: Readonly<{ screen: VerificationScreen }>) {
  const t = useTranslations('dashboard.verify');
  const notes: { key: string; text: string }[] = [];
  if (screen.missing_required.length > 0) {
    notes.push({
      key: 'missing',
      text: t('missing', { fields: screen.missing_required.map(fieldLabel).join(', ') }),
    });
  }
  if (screen.changed_fields.length > 0) {
    notes.push({
      key: 'changed',
      text: t('changed', { fields: screen.changed_fields.map(fieldLabel).join(', ') }),
    });
  }
  if (screen.fields_to_check_again.length > 0) {
    notes.push({
      key: 'new',
      text: t('new_detail', { fields: screen.fields_to_check_again.map(fieldLabel).join(', ') }),
    });
  }
  return (
    <>
      {notes.map((n) => (
        <p
          key={n.key}
          className="mb-3 rounded-lg bg-amber-50 px-3 py-2 text-[12.5px] font-medium text-amber-800"
        >
          {n.text}
        </p>
      ))}
      <FieldList title={t('required')} fields={screen.required} screen={screen} />
      {screen.optional.length > 0 && (
        <FieldList title={t('optional')} fields={screen.optional} screen={screen} />
      )}
    </>
  );
}

function FieldList({
  title,
  fields,
  screen,
}: Readonly<{ title: string; fields: string[]; screen: VerificationScreen }>) {
  const t = useTranslations('dashboard.verify');
  const toCheck = new Set([...screen.changed_fields, ...screen.fields_to_check_again]);
  const missing = new Set(screen.missing_required);
  return (
    <section className="mb-4">
      <h3 className="mb-1.5 text-[11.5px] font-semibold uppercase tracking-wide text-ink-500">
        {title}
      </h3>
      <dl className="divide-y divide-(--bd-border) rounded-lg border border-(--bd-border)">
        {fields.map((field) => (
          <div key={field} className="flex flex-col gap-0.5 px-3 py-2 sm:flex-row sm:gap-3">
            <dt className="shrink-0 text-ink-500 sm:w-40">{fieldLabel(field)}</dt>
            <dd className="min-w-0 break-words text-ink-900">
              {missing.has(field) ? (
                <span className="text-rose-600">{t('empty')}</span>
              ) : (
                formatFieldValue(screen.values[field])
              )}
              {toCheck.has(field) && (
                <span className="ml-2 rounded bg-amber-100 px-1.5 py-0.5 text-[11px] font-semibold text-amber-800">
                  {t('check')}
                </span>
              )}
            </dd>
          </div>
        ))}
      </dl>
    </section>
  );
}
