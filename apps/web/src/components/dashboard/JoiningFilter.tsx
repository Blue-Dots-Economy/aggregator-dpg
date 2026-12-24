'use client';

/** The participant list's joining filters: a date range and how the participants joined. */

import { useId } from 'react';
import { useTranslations } from 'next-intl';
import { SelectField } from '../ui/SelectField';
import { ONBOARDED_VIA, type OnboardedVia } from '../../services/dashboard.service';

/** The joining filters' values; empty strings mean no limit. */
export interface JoiningFilterValue {
  from: string;
  to: string;
  via: OnboardedVia | '';
}

/** No joining filter. */
export const NO_JOINING_FILTER: JoiningFilterValue = { from: '', to: '', via: '' };

/** Message keys for each way of joining. */
const VIA_KEYS: Record<OnboardedVia, string> = {
  bulk: 'joined_via_bulk',
  link: 'joined_via_link',
  self: 'joined_via_self',
};

const ONBOARDED_VIA_SET: ReadonlySet<string> = new Set(ONBOARDED_VIA);

/** Whether a value is one of the ways of joining. */
function isOnboardedVia(value: string): value is OnboardedVia {
  return ONBOARDED_VIA_SET.has(value);
}

export function JoiningFilter({
  value,
  onChange,
}: Readonly<{
  value: JoiningFilterValue;
  onChange: (next: JoiningFilterValue) => void;
}>) {
  const t = useTranslations('dashboard.filters');
  const fromId = useId();
  const toId = useId();
  return (
    <div className="flex flex-wrap items-center gap-2">
      <label htmlFor={fromId} className="text-[12px] text-ink-500">
        {t('joined_from')}
      </label>
      <input
        id={fromId}
        type="date"
        className="bd-input min-h-11 w-auto px-2 py-1 text-[12.5px] sm:min-h-0"
        value={value.from}
        max={value.to || undefined}
        onChange={(e) => onChange({ ...value, from: e.target.value })}
      />
      <label htmlFor={toId} className="text-[12px] text-ink-500">
        {t('joined_to')}
      </label>
      <input
        id={toId}
        type="date"
        className="bd-input min-h-11 w-auto px-2 py-1 text-[12.5px] sm:min-h-0"
        value={value.to}
        min={value.from || undefined}
        onChange={(e) => onChange({ ...value, to: e.target.value })}
      />
      <SelectField
        aria-label={t('joined_via_label')}
        className="w-auto max-w-[190px] px-2.5 py-1.5 text-[12.5px]"
        value={value.via}
        onChange={(v) => onChange({ ...value, via: isOnboardedVia(v) ? v : '' })}
        options={[
          { value: '', label: t('joined_via_any') },
          ...ONBOARDED_VIA.map((v) => ({ value: v, label: t(VIA_KEYS[v]) })),
        ]}
      />
    </div>
  );
}
