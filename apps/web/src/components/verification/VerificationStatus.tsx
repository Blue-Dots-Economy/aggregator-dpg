'use client';

/** A row's verification pill, its required-detail progress while Pending, and its note. */

import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import {
  ROW_NOTE_KEYS,
  rowNote,
  type RowNote,
  type RowVerification,
} from '../../lib/row-verification';

/** Notes in the brand colour, as they ask the coordinator to look again. */
const BRAND_NOTES: ReadonlySet<RowNote> = new Set(['check_again', 'new_detail']);

export function VerificationStatus({
  verification,
  lifecycle,
  requiredFields,
}: Readonly<{
  verification: RowVerification;
  lifecycle: string | undefined;
  /** The profile type's required details, from the verification config. */
  requiredFields: readonly string[];
}>) {
  const t = useTranslations('dashboard.verify');
  const note = rowNote(verification, lifecycle, requiredFields);
  const requiredTotal = requiredFields.length;
  const showProgress =
    verification.status === 'pending' && lifecycle !== 'draft' && requiredTotal > 0;
  const done = Math.min(verification.required_verified, requiredTotal);
  let noteClass = 'text-ink-500';
  if (note === 'required_missing') noteClass = 'font-semibold text-rose-600';
  else if (note && BRAND_NOTES.has(note)) noteClass = 'font-semibold text-primary-600';
  else if (note === 'not_checked_yet' || note === 'draft') noteClass = 'text-ink-400';
  return (
    <div className="flex flex-col items-start gap-1">
      <VerificationPill status={verification.status} />
      {showProgress && (
        <div className="flex items-center gap-2">
          <div className="h-1.5 w-14 rounded-full bg-ink-100" aria-hidden="true">
            <div
              className="h-1.5 rounded-full bg-amber-500"
              style={{ width: `${Math.round((done / requiredTotal) * 100)}%` }}
            />
          </div>
          <span className="text-[11.5px] font-semibold text-ink-600">
            {t('progress', { done, total: requiredTotal })}
          </span>
        </div>
      )}
      {note && <span className={`text-[11.5px] ${noteClass}`}>{t(ROW_NOTE_KEYS[note])}</span>}
    </div>
  );
}

/** The Pending verification or Verified pill. */
export function VerificationPill({ status }: Readonly<{ status: RowVerification['status'] }>) {
  const t = useTranslations('dashboard.verify');
  const verified = status === 'verified';
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11.5px] font-semibold ${
        verified ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-800'
      }`}
    >
      {verified ? (
        <ShieldCheck size={12} />
      ) : (
        <span aria-hidden="true" className="h-1.5 w-1.5 rounded-full bg-amber-500" />
      )}
      {verified ? t('status_verified') : t('status_pending')}
    </span>
  );
}
