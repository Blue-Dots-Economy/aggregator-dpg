'use client';

/**
 * The verify popup: one profile's details, a tick or Remove tick on each, and one save.
 *
 * A bottom sheet on phones and a centred dialog from `sm` up. Escape and the close
 * button close it, Tab stays inside, and focus returns to where it was on close.
 */

import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useDialogFocus } from '../../hooks/useDialogFocus';
import { useLocale, useTranslations } from 'next-intl';
import { Ban, Check, ShieldCheck, TriangleAlert, X } from 'lucide-react';
import { Avatar } from '../ui/Avatar';
import { Button } from '../ui/Button';
import { LifecyclePill } from '../LifecyclePill';
import { VerificationPill } from './VerificationStatus';
import { REVOKE_BUTTON_CLASS } from './VerifyButton';
import { HttpError } from '../../services/http';
import type { VerificationScreen, VerifySaveResponse } from '../../services/verification.service';
import type { LifecycleStatus } from '../../types';
import type { RowVerification } from '../../lib/row-verification';
import { useVerificationScreen, useVerifyProfile } from '../../hooks/useVerification';
import {
  isTickable,
  planSave,
  tickAllFilled,
  type SavePlan,
  type VerifyEdit,
} from '../../lib/verify-edits';
import {
  fieldLabel,
  fieldLabelList,
  formatFieldValue,
  type FieldLabels,
} from '../../lib/verification-fields';

/** API error codes the popup explains; anything else reads as "try again". */
const ERROR_KEYS: Record<string, string> = {
  ISSUER_NOT_REGISTERED: 'error_issuer_not_registered',
  NOT_VERIFIABLE: 'error_not_verifiable',
  REQUEST_IN_PROGRESS: 'error_in_progress',
};

/** Errors meaning the profile changed since it was shown; the popup reloads it. */
const RELOAD_CODES = new Set(['DETAILS_CHANGED', 'PRECONDITION_FAILED', 'MISSING_VALUE']);

/** Placeholder cards shown while the profile's details load. */
const SKELETON_CARDS = ['a', 'b', 'c', 'd', 'e'];

/** Footer message key and tone for each save result. */
const RESULT_TEXT = {
  becomes_verified: { key: 'result_becomes_verified', tone: 'font-semibold text-emerald-700' },
  stays_verified: { key: 'result_stays_verified', tone: 'font-semibold text-emerald-700' },
  back_to_pending: { key: 'result_back_to_pending', tone: 'font-semibold text-rose-600' },
} as const;

/** A save's retry key, kept while the same changes are retried. */
interface RetryKey {
  signature: string;
  key: string;
}

export function VerifyDialog({
  itemId,
  name,
  initials,
  typeLabel,
  lifecycle,
  rowStatus,
  revoke,
  fieldLabels,
  onClose,
  onSaved,
}: Readonly<{
  itemId: string;
  name: string;
  /** The row's avatar initials. */
  initials: string;
  /** The profile type, as the table heading names it. */
  typeLabel: string;
  lifecycle: LifecycleStatus | undefined;
  /** The row's verification status, shown until the profile's details load. */
  rowStatus: RowVerification['status'] | undefined;
  /** The popup was opened from Revoke, so details can only lose ticks. */
  revoke: boolean;
  /** The domain's field titles from its item schema. */
  fieldLabels?: FieldLabels | undefined;
  /** Called when the popup closes without saving. */
  onClose: () => void;
  /** Called after a save with the sentence to show in a toast. */
  onSaved: (message: string) => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const tCommon = useTranslations('common');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const retryKey = useRef<RetryKey | null>(null);
  const screen = useVerificationScreen(itemId);
  const save = useVerifyProfile();
  const [edits, setEdits] = useState<Record<string, VerifyEdit>>({});
  const [reloaded, setReloaded] = useState(false);

  useDialogFocus(true, dialogRef, closeRef, onClose);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    return () => {
      document.body.style.overflow = previousOverflow;
    };
  }, []);

  const data = screen.data && screen.data.status !== 'not_applicable' ? screen.data : undefined;
  const removeOnly = removeOnlyReason(lifecycle, revoke);
  const plan = data ? planSave(data, edits) : null;
  const errorCode = save.error instanceof HttpError ? save.error.code : undefined;
  let status = rowStatus;
  if (data) status = data.status === 'verified' ? 'verified' : 'pending';

  const setEdit = (field: string, edit: VerifyEdit | null) => {
    setEdits((prev) => {
      const { [field]: _dropped, ...rest } = prev;
      return edit ? { ...rest, [field]: edit } : rest;
    });
  };

  const submit = () => {
    if (!data?.review_version || !plan?.canSave) return;
    const signature = JSON.stringify([data.review_version, plan.verify, plan.revoke]);
    if (retryKey.current?.signature !== signature) {
      retryKey.current = { signature, key: crypto.randomUUID() };
    }
    save.mutate(
      {
        itemId,
        verify: plan.verify,
        revoke: plan.revoke,
        reviewVersion: data.review_version,
        idempotencyKey: retryKey.current.key,
      },
      {
        onSuccess: (result) => onSaved(savedMessage(result, data, name, t)),
        onError: (error) => {
          if (error instanceof HttpError && RELOAD_CODES.has(error.code ?? '')) {
            setEdits({});
            setReloaded(true);
          }
        },
      },
    );
  };

  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center bg-[rgb(13_21_48/0.35)] p-0 sm:items-center sm:p-5">
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        className="static m-0 flex max-h-[92dvh] w-full max-w-none flex-col overflow-hidden rounded-t-[20px] border-0 bg-white p-0 text-inherit shadow-2xl sm:max-h-[calc(100dvh-40px)] sm:max-w-[640px] sm:rounded-2xl"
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
              {data && <HeaderMeta screen={data} />}
              <LifecyclePill status={lifecycle ?? 'live'} />
              <span className="text-[12px] text-ink-400">{typeLabel}</span>
            </div>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={onClose}
            aria-label={t('close')}
            className="-mr-2 -mt-2 grid h-11 w-11 shrink-0 place-items-center rounded-[10px] text-ink-400 hover:bg-ink-50"
          >
            <X size={18} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-5 sm:px-[22px]">
          <output className="block">
            {reloaded && <Notice>{t('error_details_changed')}</Notice>}
          </output>
          {screen.isPending && (
            <div className="flex flex-col gap-2">
              {SKELETON_CARDS.map((k) => (
                <div key={k} className="h-[58px] animate-pulse rounded-[10px] bg-ink-50" />
              ))}
            </div>
          )}
          {data && (
            <ScreenBody
              screen={data}
              edits={edits}
              labels={fieldLabels}
              removeOnly={removeOnly}
              onEdit={setEdit}
              onTickAll={() => setEdits((prev) => tickAllFilled(data, prev))}
            />
          )}
        </div>

        <div className="flex flex-col gap-3 border-t border-(--bd-border) px-5 py-3.5 sm:flex-row sm:items-center sm:px-[22px]">
          <p aria-live="polite" className="flex-1 text-[12.5px] leading-snug">
            <FooterText
              plan={plan}
              screen={data}
              labels={fieldLabels}
              removeOnly={removeOnly}
              loading={screen.isPending}
              loadFailed={screen.isError}
              errorKey={
                save.isError && !RELOAD_CODES.has(errorCode ?? '')
                  ? (ERROR_KEYS[errorCode ?? ''] ?? 'error_unavailable')
                  : null
              }
            />
          </p>
          <div className="flex justify-end gap-2">
            <Button kind="ghost" onClick={onClose} className="min-h-11 justify-center sm:min-h-0">
              {data ? tCommon('cancel') : t('close')}
            </Button>
            {data && plan && (
              <Button
                kind={revoke ? 'ghost' : 'primary'}
                icon={revoke ? <Ban size={15} aria-hidden="true" /> : <ShieldCheck size={15} />}
                disabled={!plan.canSave || save.isPending}
                onClick={submit}
                className={`min-h-11 justify-center sm:min-h-0 ${revoke ? REVOKE_BUTTON_CLASS : ''}`}
              >
                {save.isPending ? t('saving') : saveLabel(plan, revoke, t)}
              </Button>
            )}
          </div>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

type Translate = ReturnType<typeof useTranslations<'dashboard.verify'>>;

/** Why the popup only takes ticks off: the profile is a draft, or it was opened from Revoke. */
type RemoveOnly = 'draft' | 'revoke' | null;

function removeOnlyReason(lifecycle: LifecycleStatus | undefined, revoke: boolean): RemoveOnly {
  if (lifecycle === 'draft') return 'draft';
  return revoke ? 'revoke' : null;
}

/** Message keys for a ✓ that cannot be used, and for the footer when nothing is chosen. */
const REMOVE_ONLY_KEYS = {
  draft: { tick: 'not_verifiable_draft', hint: 'hint_draft' },
  revoke: { tick: 'tick_use_verify', hint: 'hint_revoke' },
} as const;

/** The footer hint for a popup that only takes ticks off; a draft with no tick says only that it is a draft. */
function removeOnlyHint(removeOnly: 'draft' | 'revoke', screen: VerificationScreen): string {
  const anyTick = Object.values(screen.fields).some(
    (f) => f.state === 'verified' || f.state === 'check_again',
  );
  return removeOnly === 'draft' && !anyTick
    ? 'hint_draft_no_ticks'
    : REMOVE_ONLY_KEYS[removeOnly].hint;
}

/** The save button's label, naming what the save does. */
function saveLabel(plan: SavePlan, revoke: boolean, t: Translate): string {
  if (plan.revoke.length > 0) {
    return plan.verify.length > 0
      ? t('save_verify_remove', { verify: plan.verify.length, remove: plan.revoke.length })
      : t('save_remove', { remove: plan.revoke.length });
  }
  if (plan.verify.length > 0) return t('save_verify', { count: plan.verify.length });
  return t(revoke ? 'revoke' : 'verify');
}

/** The toast after a save, from the status before and after it. */
function savedMessage(
  result: VerifySaveResponse,
  before: VerificationScreen,
  name: string,
  t: Translate,
): string {
  const was = before.status === 'verified';
  if (!was && result.status === 'verified') return t('toast_now_verified', { name });
  if (was && result.status === 'pending') return t('toast_back_to_pending', { name });
  if (result.status === 'verified') return t('toast_stays_verified');
  const required = Object.entries(before.fields).filter(([, f]) => f.required);
  const done = required.filter(([field]) => result.verified_fields.includes(field)).length;
  return t('toast_stays_pending', { done, total: required.length });
}

function HeaderMeta({ screen }: Readonly<{ screen: VerificationScreen }>) {
  const t = useTranslations('dashboard.verify');
  const locale = useLocale();
  if (screen.status === 'verified') {
    const date = screen.signed_at ?? screen.verified_at;
    return (
      <span className="text-[12px] text-ink-500">
        {t('verified_by', {
          name: screen.verified_by_name ?? t('your_organisation'),
          date: date
            ? new Intl.DateTimeFormat(locale, { dateStyle: 'medium' }).format(new Date(date))
            : '',
        })}
      </span>
    );
  }
  return (
    <span className="text-[12px] font-semibold text-ink-500">
      {t('progress', { done: screen.required_verified, total: screen.required_total })}
    </span>
  );
}

function FooterText({
  plan,
  screen,
  labels,
  removeOnly,
  loading,
  loadFailed,
  errorKey,
}: Readonly<{
  plan: SavePlan | null;
  screen: VerificationScreen | undefined;
  labels: FieldLabels | undefined;
  /** Why details can only lose ticks, or `null` when they can also be ticked. */
  removeOnly: RemoveOnly;
  loading: boolean;
  loadFailed: boolean;
  errorKey: string | null;
}>) {
  const t = useTranslations('dashboard.verify');
  if (errorKey) return <span className="text-rose-600">{t(errorKey)}</span>;
  if (loading) return <span className="text-ink-400">{t('loading')}</span>;
  if (loadFailed || !plan || !screen) {
    return <span className="text-rose-600">{t('load_failed')}</span>;
  }
  if (plan.result === 'nothing') {
    if (removeOnly)
      return <span className="text-ink-500">{t(removeOnlyHint(removeOnly, screen))}</span>;
    const anyTickable = Object.values(screen.fields).some((f) => isTickable(f.state));
    return (
      <span className="text-ink-500">{t(anyTickable ? 'hint_start' : 'hint_all_verified')}</span>
    );
  }
  if (plan.result === 'stays_pending') {
    const toTick = plan.requiredLeft.filter((field) => !plan.notAddedLeft.includes(field));
    return (
      <span className="text-ink-700">
        <span className="font-semibold">
          {plan.verify.length > 0 && `${t('result_ticked_verified')} `}
          {toTick.length > 0 &&
            t('result_stays_pending', {
              fields: fieldLabelList(toTick, labels),
              count: toTick.length,
            })}
          {toTick.length === 0 &&
            t('result_waits_for_participant', {
              fields: fieldLabelList(plan.notAddedLeft, labels),
            })}
        </span>
        {toTick.length > 0 && plan.notAddedLeft.length > 0 && (
          <span className="text-ink-500">
            {' '}
            {t('result_participant_adds', {
              fields: fieldLabelList(plan.notAddedLeft, labels),
            })}
          </span>
        )}
      </span>
    );
  }
  const text = RESULT_TEXT[plan.result];
  return (
    <>
      <span className={text.tone}>{t(text.key)}</span>
      {plan.result === 'stays_verified' && plan.revoke.length > 0 && (
        <span className="text-ink-500">
          {' '}
          {t('result_removed_not_checked', { count: plan.revoke.length })}
        </span>
      )}
      {plan.result === 'back_to_pending' && (
        <span className="text-ink-500"> {t('result_others_keep')}</span>
      )}
    </>
  );
}

function Notice({ children }: Readonly<{ children: ReactNode }>) {
  return (
    <div className="mb-4 flex gap-2 rounded-[10px] border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-[12.5px] text-rose-700">
      <TriangleAlert size={16} aria-hidden="true" className="mt-px shrink-0" />
      <span>{children}</span>
    </div>
  );
}

function ScreenBody({
  screen,
  edits,
  labels,
  removeOnly,
  onEdit,
  onTickAll,
}: Readonly<{
  screen: VerificationScreen;
  edits: Readonly<Record<string, VerifyEdit>>;
  labels: FieldLabels | undefined;
  /** Why details can only lose ticks, or `null` when they can also be ticked. */
  removeOnly: RemoveOnly;
  onEdit: (field: string, edit: VerifyEdit | null) => void;
  onTickAll: () => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const shown = (fields: string[]) => fields.filter((f) => Object.hasOwn(screen.fields, f));
  const canTickAll =
    !removeOnly &&
    Object.entries(screen.fields).some(([field, f]) => !edits[field] && isTickable(f.state));
  const optional = shown(screen.optional);
  return (
    <>
      <div className="mb-2 flex items-center justify-between gap-2">
        <h3 className="text-[11.5px] font-bold uppercase tracking-[.09em] text-ink-400">
          {t('required')}
        </h3>
        {canTickAll && (
          <button
            type="button"
            onClick={onTickAll}
            className="flex min-h-11 items-center gap-1 text-[12.5px] font-semibold text-primary-600 hover:underline sm:min-h-0"
          >
            <Check size={14} strokeWidth={2.4} aria-hidden="true" />
            {t('tick_all')}
          </button>
        )}
      </div>
      <FieldList
        fields={shown(screen.required)}
        screen={screen}
        edits={edits}
        labels={labels}
        removeOnly={removeOnly}
        onEdit={onEdit}
      />
      {optional.length > 0 && (
        <>
          <h3 className="mb-2 mt-5 text-[11.5px] font-bold uppercase tracking-[.09em] text-ink-400">
            {t('optional')}
          </h3>
          <FieldList
            fields={optional}
            screen={screen}
            edits={edits}
            labels={labels}
            removeOnly={removeOnly}
            onEdit={onEdit}
          />
        </>
      )}
    </>
  );
}

function FieldList({
  fields,
  screen,
  edits,
  labels,
  removeOnly,
  onEdit,
}: Readonly<{
  fields: string[];
  screen: VerificationScreen;
  edits: Readonly<Record<string, VerifyEdit>>;
  labels: FieldLabels | undefined;
  removeOnly: RemoveOnly;
  onEdit: (field: string, edit: VerifyEdit | null) => void;
}>) {
  return (
    <ul className="flex flex-col gap-2">
      {fields.map((field) => (
        <FieldRow
          key={field}
          field={field}
          screen={screen}
          edit={edits[field]}
          labels={labels}
          removeOnly={removeOnly}
          onEdit={(edit) => onEdit(field, edit)}
        />
      ))}
    </ul>
  );
}

/** Tag styles for each detail tag. */
const TAG_STYLE = {
  verified: 'bg-emerald-50 text-emerald-700',
  will_verify: 'bg-white text-emerald-700 ring-1 ring-emerald-300',
  will_remove: 'bg-white text-rose-700 ring-1 ring-rose-300',
  check_again: 'bg-(--bd-primary-50) text-primary-600',
  new: 'bg-(--bd-primary-50) text-primary-600',
  not_checked: 'bg-ink-50 text-ink-500',
  not_added: 'bg-ink-50 text-ink-500',
  not_added_required: 'bg-rose-50 text-rose-600',
} as const;

/** Message key for each detail tag. */
const TAG_KEYS: Record<keyof typeof TAG_STYLE, string> = {
  verified: 'tag_verified',
  will_verify: 'tag_will_verify',
  will_remove: 'tag_will_remove',
  check_again: 'tag_check_again',
  new: 'tag_new',
  not_checked: 'tag_not_checked',
  not_added: 'not_added',
  not_added_required: 'not_added',
};

/** Picks a detail's tag from its state and any pending change. */
function tagOf(
  state: VerificationScreen['fields'][string],
  edit: VerifyEdit | undefined,
  profileVerified: boolean,
): keyof typeof TAG_STYLE {
  if (edit) return edit === 'revoke' ? 'will_remove' : 'will_verify';
  if (state.state === 'verified') return 'verified';
  if (state.state === 'check_again') return 'check_again';
  if (state.state === 'not_added') return state.required ? 'not_added_required' : 'not_added';
  return profileVerified ? 'new' : 'not_checked';
}

const ACTION_BASE =
  'grid h-11 w-11 place-items-center rounded-[10px] border transition sm:h-10 sm:w-10';

function FieldRow({
  field,
  screen,
  edit,
  labels,
  removeOnly,
  onEdit,
}: Readonly<{
  field: string;
  screen: VerificationScreen;
  edit: VerifyEdit | undefined;
  labels: FieldLabels | undefined;
  removeOnly: RemoveOnly;
  onEdit: (edit: VerifyEdit | null) => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const state = screen.fields[field];
  if (!state) return null;
  const empty = state.state === 'not_added';
  const tag = tagOf(state, edit, screen.status === 'verified');

  let card = 'border-(--bd-border) bg-white';
  if (edit === 'revoke') card = 'border-rose-300 bg-rose-50/40';
  else if (edit === 'verify') card = 'border-emerald-300 bg-emerald-50/40';
  else if (empty && state.required) card = 'border-rose-200 bg-rose-50/40';

  let valueClass = 'font-semibold text-ink-900';
  if (empty) valueClass = state.required ? 'font-semibold text-rose-600' : 'text-ink-400';

  return (
    <li className={`flex items-center gap-3 rounded-[10px] border px-3.5 py-2.5 ${card}`}>
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-2 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-400">
          {fieldLabel(field, labels)}
          <span
            className={`rounded px-1.5 py-px text-[10.5px] normal-case tracking-normal ${TAG_STYLE[tag]}`}
          >
            {t(TAG_KEYS[tag])}
          </span>
        </div>
        <div className={`mt-0.5 break-words text-[14px] ${valueClass}`}>
          {empty ? t('not_added') : formatFieldValue(screen.values[field])}
        </div>
      </div>
      <div className="flex shrink-0 items-center gap-1.5">
        <FieldActions
          label={fieldLabel(field, labels)}
          state={state.state}
          edit={edit}
          removeOnly={removeOnly}
          onEdit={onEdit}
        />
      </div>
    </li>
  );
}

/** Why a detail's ✓ cannot be used, or `null` when it can; a detail never filled in says so first. */
function blockedTickKey(
  state: VerificationScreen['fields'][string]['state'],
  removeOnly: RemoveOnly,
): string | null {
  if (state === 'not_added') return 'action_not_added';
  return removeOnly ? REMOVE_ONLY_KEYS[removeOnly].tick : null;
}

function FieldActions({
  label,
  state,
  edit,
  removeOnly,
  onEdit,
}: Readonly<{
  /** The detail's title, named in each button's accessible label. */
  label: string;
  state: VerificationScreen['fields'][string]['state'];
  edit: VerifyEdit | undefined;
  removeOnly: RemoveOnly;
  onEdit: (edit: VerifyEdit | null) => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const tick = <Check size={18} strokeWidth={2.4} aria-hidden="true" />;
  const cross = <Ban size={16} aria-hidden="true" />;
  if (edit === 'revoke') {
    return (
      <button
        type="button"
        onClick={() => onEdit(null)}
        aria-label={t('action_undo_remove_field', { field: label })}
        title={t('action_undo_remove')}
        className={`${ACTION_BASE} border-rose-500 bg-rose-500 text-white`}
      >
        {cross}
      </button>
    );
  }
  if (edit === 'verify') {
    return (
      <button
        type="button"
        onClick={() => onEdit(null)}
        aria-label={t('action_undo_verify_field', { field: label })}
        title={t('action_undo_verify')}
        className={`${ACTION_BASE} border-emerald-500 bg-emerald-500 text-white`}
      >
        {tick}
      </button>
    );
  }
  const remove = (
    <button
      type="button"
      onClick={() => onEdit('revoke')}
      aria-label={t('action_remove_field', { field: label })}
      title={t('action_remove')}
      className={`${ACTION_BASE} border-rose-200 bg-white text-rose-600 hover:bg-rose-50`}
    >
      {cross}
    </button>
  );
  if (state === 'verified' || (state === 'check_again' && removeOnly)) return remove;
  const blockedKey = blockedTickKey(state, removeOnly);
  if (blockedKey) {
    const reason = t(blockedKey);
    return (
      <button
        type="button"
        disabled
        aria-label={reason}
        title={reason}
        className={`${ACTION_BASE} cursor-not-allowed border-(--bd-border) text-ink-300`}
      >
        {tick}
      </button>
    );
  }
  const verify = (
    <button
      type="button"
      onClick={() => onEdit('verify')}
      aria-label={t('action_verify_field', { field: label })}
      title={t('action_verify')}
      className={`${ACTION_BASE} border-(--bd-border) bg-white text-emerald-600 hover:border-emerald-400 hover:bg-emerald-50`}
    >
      {tick}
    </button>
  );
  if (state !== 'check_again') return verify;
  return (
    <>
      {verify}
      {remove}
    </>
  );
}
