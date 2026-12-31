'use client';

/** The applied-filter chips beside the participant list's title, each removable, with Clear all. */

import { useEffect, useRef } from 'react';
import { useLocale, useTranslations } from 'next-intl';
import { X } from 'lucide-react';
import {
  NO_FILTERS,
  PROFILE_STATUSES,
  type DashboardFilterValue,
} from '@/lib/dashboard-url-filters';
import type { FiltersChange, StatusChoice } from './DashboardFilters';

interface AppliedChip {
  id: string;
  label: string;
  remove: (prev: DashboardFilterValue) => DashboardFilterValue;
}

/** A joining day as the locale writes it, read in UTC so the day never shifts. */
function formatDay(day: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: 'medium', timeZone: 'UTC' }).format(
    new Date(`${day}T00:00:00Z`),
  );
}

/**
 * Shows one chip per applied filter value and a Clear all link; nothing when no filter applies.
 *
 * @param value - The applied filters.
 * @param statusChoices - The lifecycle statuses of this list, for their labels.
 * @param onChange - Applies a change to the filters.
 */
export function AppliedFilters({
  value,
  statusChoices,
  onChange,
}: Readonly<{
  value: DashboardFilterValue;
  statusChoices: readonly StatusChoice[];
  onChange: FiltersChange;
}>) {
  const t = useTranslations('dashboard.filters');
  const locale = useLocale();
  const groupRef = useRef<HTMLFieldSetElement | null>(null);
  const pendingFocus = useRef(false);

  const chips: AppliedChip[] = [
    ...value.statuses.map((status) => ({
      id: `status:${status}`,
      label: statusChoices.find((c) => c.value === status)?.label ?? status,
      remove: (prev: DashboardFilterValue) => ({
        ...prev,
        statuses: prev.statuses.filter((s) => s !== status),
      }),
    })),
    ...PROFILE_STATUSES.filter((status) => value.profileStatuses.includes(status)).map(
      (status) => ({
        id: `profile:${status}`,
        label: t(status === 'live' ? 'lifecycle_live' : 'lifecycle_draft'),
        remove: (prev: DashboardFilterValue) => ({
          ...prev,
          profileStatuses: prev.profileStatuses.filter((s) => s !== status),
        }),
      }),
    ),
    ...(value.from
      ? [
          {
            id: 'from',
            label: t('chip_from', { date: formatDay(value.from, locale) }),
            remove: (prev: DashboardFilterValue) => ({ ...prev, from: '' }),
          },
        ]
      : []),
    ...(value.to
      ? [
          {
            id: 'to',
            label: t('chip_to', { date: formatDay(value.to, locale) }),
            remove: (prev: DashboardFilterValue) => ({ ...prev, to: '' }),
          },
        ]
      : []),
  ];

  useEffect(() => {
    if (!pendingFocus.current) return;
    pendingFocus.current = false;
    groupRef.current?.focus();
  });

  if (chips.length === 0) return null;

  return (
    <fieldset
      ref={groupRef}
      tabIndex={-1}
      aria-label={t('applied_filters')}
      className="m-0 flex min-w-0 flex-wrap items-center gap-1.5 border-0 p-0 outline-none"
    >
      {chips.map((chip) => (
        <span
          key={chip.id}
          className="inline-flex min-h-8 items-center gap-1 rounded-full border border-(--bd-primary-100) bg-(--bd-primary-50) py-0.5 pl-2.5 pr-1 text-[12px] font-semibold text-primary-700"
        >
          {chip.label}
          <button
            type="button"
            aria-label={t('remove_filter', { label: chip.label })}
            onClick={() => {
              pendingFocus.current = true;
              onChange(chip.remove);
            }}
            className="grid h-6 w-6 place-items-center rounded-full opacity-70 hover:bg-white/70 hover:opacity-100"
          >
            <X size={12} aria-hidden="true" />
          </button>
        </span>
      ))}
      <button
        type="button"
        onClick={() => onChange(() => NO_FILTERS)}
        className="min-h-8 rounded-md px-1.5 text-[12px] font-bold text-rose-600 hover:underline"
      >
        {t('clear_all')}
      </button>
    </fieldset>
  );
}
