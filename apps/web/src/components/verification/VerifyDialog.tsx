'use client';

/**
 * The verify popup: one profile's fields, what is missing or new, and the Verify button.
 *
 * A bottom sheet on phones and a centred dialog from `sm` up. Escape and the close
 * button close it, Tab stays inside, and focus returns to where it was on close.
 */

import { useEffect, useId, useRef, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useLocale, useTranslations } from 'next-intl';
import { Check, Info, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { LifecyclePill } from '../LifecyclePill';
import { VerificationPill } from './VerificationStatus';
import { HttpError } from '../../services/http';
import type { VerificationScreen } from '../../services/verification.service';
import type { LifecycleStatus } from '../../types';
import type { RowVerification } from '../../lib/row-verification';
import { useVerificationScreen, useVerifyProfile } from '../../hooks/useVerification';
import {
  fieldLabel,
  fieldLabelList,
  formatFieldValue,
  type FieldLabels,
} from '../../lib/verification-fields';

/** API error codes the popup explains; anything else reads as "try again". */
const ERROR_KEYS: Record<string, string> = {
  DETAILS_CHANGED: 'error_details_changed',
  PRECONDITION_FAILED: 'error_details_changed',
  ISSUER_NOT_REGISTERED: 'error_issuer_not_registered',
  MISSING_REQUIRED: 'error_missing_required',
  NOTHING_TO_CHECK: 'error_nothing_to_check',
  NOT_VERIFIABLE: 'error_not_verifiable',
};

/** Placeholder cards shown while the profile's fields load. */
const SKELETON_CARDS = ['a', 'b', 'c', 'd', 'e'];

/** Notice tones at the top of the popup's body. */
const NOTICE_TONE = {
  changed: 'border-amber-200 bg-amber-50 text-amber-800',
  new: 'border-(--bd-primary-100) bg-(--bd-primary-50) text-primary-700',
  error: 'border-rose-200 bg-rose-50 text-rose-700',
} as const;

/** Whether the screen as shown can be signed. */
function canVerify(screen: VerificationScreen): boolean {
  if (screen.review_version === null || screen.missing_required.length > 0) return false;
  return screen.status === 'pending' || screen.fields_to_check_again.length > 0;
}

/** Whether a field has no value to show. */
function isEmptyValue(value: unknown): boolean {
  return (
    value === null ||
    value === undefined ||
    value === '' ||
    (Array.isArray(value) && value.length === 0)
  );
}

export function VerifyDialog({
  itemId,
  name,
  initials,
  typeLabel,
  lifecycle,
  rowStatus,
  fieldLabels,
  onClose,
}: Readonly<{
  /** The profile to show; `null` keeps the popup closed. */
  itemId: string | null;
  name: string;
  /** The row's avatar initials. */
  initials: string;
  /** The profile type, as the table heading names it. */
  typeLabel: string;
  lifecycle: LifecycleStatus | undefined;
  /** The row's verification status, shown until the profile's fields load. */
  rowStatus: RowVerification['status'] | undefined;
  /** The domain's field titles from its item schema. */
  fieldLabels?: FieldLabels | undefined;
  /** Called with whether the profile was verified while the popup was open. */
  onClose: (verified: boolean) => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const tCommon = useTranslations('common');
  const locale = useLocale();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const screen = useVerificationScreen(itemId);
  const verify = useVerifyProfile();
  const open = itemId !== null;
  const close = () => onClose(verify.isSuccess);

  useDialogFocus(open, dialogRef, closeRef, close);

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
  const detailsChanged =
    verify.isError && (errorCode === 'DETAILS_CHANGED' || errorCode === 'PRECONDITION_FAILED');
  const status = data && data.status !== 'not_applicable' ? data.status : rowStatus;
  const missing = data?.missing_required ?? [];
  const verifiedLine =
    data?.status === 'verified'
      ? t('verified_by', {
          name: data.verified_by_name ?? t('your_organisation'),
          date: data.verified_at
            ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(
                new Date(data.verified_at),
              )
            : '',
        })
      : null;
  const nothingNew = data?.status === 'verified' && !canVerify(data) && missing.length === 0;
  const hideVerify = verify.isSuccess || screen.isError || nothingNew;
  const showCancel = !hideVerify && missing.length === 0;

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(13_21_48/0.35)] p-0 sm:items-center sm:p-5">
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="static m-0 flex max-h-[92dvh] w-full max-w-none flex-col overflow-hidden rounded-t-[20px] border-0 bg-white p-0 text-inherit shadow-2xl sm:max-h-[calc(100dvh-40px)] sm:max-w-[600px] sm:rounded-2xl"
      >
        <div className="flex items-start gap-3 border-b border-(--bd-border) px-5 pb-4 pt-5 sm:px-[22px]">
          <Avatar initials={initials} size={40} />
          <div className="min-w-0 flex-1">
            <h2 id={titleId} className="truncate font-display text-[17px] font-bold text-ink-900">
              {name}
            </h2>
            <div className="truncate font-mono text-[12px] text-ink-400">{itemId}</div>
            <div className="mt-2 flex flex-wrap items-center gap-2">
              {status && <VerificationPill status={status} />}
              <LifecyclePill status={lifecycle ?? 'live'} />
              <span className="text-[12px] text-ink-400">{typeLabel}</span>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={close}
            aria-label={t('close')}
            className="-mr-2 -mt-2 grid h-11 w-11 shrink-0 place-items-center rounded-[10px] text-ink-400 hover:bg-ink-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-[22px]">
          {detailsChanged && <Notice tone="error">{t('error_details_changed')}</Notice>}
          {screen.isPending && (
            <div className="flex flex-col gap-2">
              {SKELETON_CARDS.map((k) => (
                <div key={k} className="h-[58px] animate-pulse rounded-[10px] bg-ink-50" />
              ))}
            </div>
          )}
          {data && <ScreenBody screen={data} labels={fieldLabels} />}
        </div>

        <div className="flex flex-col gap-3 border-t border-(--bd-border) px-5 py-3.5 sm:flex-row sm:items-center sm:px-[22px]">
          <p aria-live="polite" className="flex-1 text-[12.5px]">
            <FooterText
              succeeded={verify.isSuccess}
              errorKey={
                verify.isError && !detailsChanged
                  ? (ERROR_KEYS[errorCode ?? ''] ?? 'error_unavailable')
                  : null
              }
              loading={screen.isPending}
              loadFailed={screen.isError}
              missing={missing}
              labels={fieldLabels}
              verifiedLine={verifiedLine}
              nothingNew={nothingNew}
            />
          </p>
          <div className="flex justify-end gap-2">
            <Button kind="ghost" onClick={close} className="min-h-11 justify-center sm:min-h-0">
              {showCancel ? tCommon('cancel') : t('close')}
            </Button>
            {!hideVerify && (
              <Button
                kind="primary"
                icon={<ShieldCheck size={15} />}
                disabled={!data || !canVerify(data) || verify.isPending}
                onClick={() => {
                  if (data?.review_version && itemId) {
                    verify.mutate({ itemId, reviewVersion: data.review_version });
                  }
                }}
                className="min-h-11 justify-center sm:min-h-0"
              >
                {verify.isPending ? t('verifying') : t('verify')}
              </Button>
            )}
          </div>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

function FooterText({
  succeeded,
  errorKey,
  loading,
  loadFailed,
  missing,
  labels,
  verifiedLine,
  nothingNew,
}: Readonly<{
  succeeded: boolean;
  errorKey: string | null;
  loading: boolean;
  loadFailed: boolean;
  missing: string[];
  labels: FieldLabels | undefined;
  verifiedLine: string | null;
  nothingNew: boolean;
}>) {
  const t = useTranslations('dashboard.verify');
  if (succeeded) return <span className="text-emerald-700">{t('success')}</span>;
  if (errorKey) return <span className="text-rose-600">{t(errorKey)}</span>;
  if (loading) return <span className="text-ink-400">{t('loading')}</span>;
  if (loadFailed) return <span className="text-rose-600">{t('load_failed')}</span>;
  if (missing.length > 0) {
    return (
      <span className="font-semibold text-rose-600">
        {t('cannot_verify_missing', { fields: fieldLabelList(missing, labels) })}
      </span>
    );
  }
  if (nothingNew && verifiedLine) {
    return <span className="text-ink-500">{t('nothing_new', { verified: verifiedLine })}</span>;
  }
  return <span className="text-ink-500">{verifiedLine ?? t('check_hint')}</span>;
}

function Notice({
  tone,
  children,
}: Readonly<{ tone: keyof typeof NOTICE_TONE; children: ReactNode }>) {
  const Icon = tone === 'new' ? Info : TriangleAlert;
  return (
    <div
      className={`mb-4 flex gap-2 rounded-[10px] border px-3.5 py-2.5 text-[12.5px] ${NOTICE_TONE[tone]}`}
    >
      <Icon size={16} aria-hidden="true" className="mt-px shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function ScreenBody({
  screen,
  labels,
}: Readonly<{ screen: VerificationScreen; labels: FieldLabels | undefined }>) {
  const t = useTranslations('dashboard.verify');
  return (
    <>
      {screen.changed_fields.length > 0 && (
        <Notice tone="changed">
          {t('row_changed', { fields: fieldLabelList(screen.changed_fields, labels) })}
        </Notice>
      )}
      {screen.fields_to_check_again.length > 0 && (
        <Notice tone="new">
          {t('row_new_detail', {
            fields: fieldLabelList(screen.fields_to_check_again, labels),
          })}
        </Notice>
      )}
      <FieldSection
        title={t('required')}
        kind="required"
        fields={screen.required}
        screen={screen}
        labels={labels}
      />
      {screen.optional.length > 0 && (
        <FieldSection
          title={t('optional')}
          kind="optional"
          fields={screen.optional}
          screen={screen}
          labels={labels}
        />
      )}
    </>
  );
}

function FieldSection({
  title,
  kind,
  fields,
  screen,
  labels,
}: Readonly<{
  title: string;
  kind: 'required' | 'optional';
  fields: string[];
  screen: VerificationScreen;
  labels: FieldLabels | undefined;
}>) {
  return (
    <section className="mb-5 last:mb-0">
      <h3 className="mb-2 text-[11.5px] font-bold uppercase tracking-[.09em] text-ink-400">
        {title}
      </h3>
      <ul className="flex flex-col gap-2">
        {fields.map((field) => (
          <FieldCard key={field} field={field} kind={kind} screen={screen} labels={labels} />
        ))}
      </ul>
    </section>
  );
}

function FieldCard({
  field,
  kind,
  screen,
  labels,
}: Readonly<{
  field: string;
  kind: 'required' | 'optional';
  screen: VerificationScreen;
  labels: FieldLabels | undefined;
}>) {
  const t = useTranslations('dashboard.verify');
  const raw = screen.values[field];
  const empty = screen.missing_required.includes(field) || isEmptyValue(raw);
  const changed = screen.changed_fields.includes(field);
  const isNew = screen.fields_to_check_again.includes(field);
  const missingRequired = empty && kind === 'required';
  const ticked = screen.status === 'verified' && !empty && !changed && !isNew;

  let card = 'border-(--bd-border) bg-white';
  if (missingRequired) card = 'border-rose-200 bg-rose-50/60';
  else if (changed) card = 'border-rose-200 bg-rose-50/40';
  else if (isNew) card = 'border-(--bd-primary-100) bg-(--bd-primary-50)';

  let valueClass = 'font-semibold text-ink-900';
  if (missingRequired) valueClass = 'font-semibold text-rose-600';
  else if (empty) valueClass = 'text-ink-400';

  return (
    <li className={`flex items-center gap-3 rounded-[10px] border px-3.5 py-2.5 ${card}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-400">
          {fieldLabel(field, labels)}
          {changed && (
            <span className="rounded bg-rose-50 px-1.5 py-px text-[10.5px] normal-case tracking-normal text-rose-700">
              {t('tag_changed')}
            </span>
          )}
          {isNew && (
            <span className="rounded bg-(--bd-primary-50) px-1.5 py-px text-[10.5px] normal-case tracking-normal text-primary-600">
              {t('tag_new')}
            </span>
          )}
        </div>
        <div className={`mt-0.5 break-words text-[14px] ${valueClass}`}>
          {empty ? t('not_added') : formatFieldValue(raw)}
        </div>
      </div>
      {ticked && (
        <Check
          size={15}
          strokeWidth={2.4}
          role="img"
          aria-label={t('status_verified')}
          className="shrink-0 text-emerald-500"
        />
      )}
    </li>
  );
}
