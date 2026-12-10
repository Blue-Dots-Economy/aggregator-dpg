'use client';

/** A row's verification pill, with what changed or what is new to check underneath. */

import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import type { RowVerification } from '../../lib/row-verification';
import { fieldLabelList, type FieldLabels } from '../../lib/verification-fields';

export function VerificationStatus({
  verification,
  fieldLabels,
}: Readonly<{ verification: RowVerification; fieldLabels?: FieldLabels | undefined }>) {
  const t = useTranslations('dashboard.verify');
  const note = rowNote(verification, fieldLabels, (key, fields) => t(key, { fields }));
  return (
    <div className="flex flex-col items-start gap-0.5">
      <VerificationPill status={verification.status} />
      {note && <span className="text-[11.5px] text-ink-500">{note}</span>}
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

/** The row's note: changed fields first, else the new details to check, else nothing. */
function rowNote(
  verification: RowVerification,
  labels: FieldLabels | undefined,
  text: (key: 'row_changed' | 'row_new_detail', fields: string) => string,
): string | null {
  if (verification.changed_fields.length > 0) {
    return text('row_changed', fieldLabelList(verification.changed_fields, labels));
  }
  if (verification.fields_to_check_again.length > 0) {
    return text('row_new_detail', fieldLabelList(verification.fields_to_check_again, labels));
  }
  return null;
}
