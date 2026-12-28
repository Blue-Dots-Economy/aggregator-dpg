'use client';

/** The participant list's Filters button and its "All filters" panel, whose choices apply at once. */

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { I } from '@/icons';
import { X } from 'lucide-react';
import { useDialogFocus } from '@/hooks/useDialogFocus';
import {
  NO_FILTERS,
  PROFILE_STATUSES,
  isJoinDay,
  type DashboardFilterValue,
  type ProfileStatus,
} from '@/lib/dashboard-url-filters';

export { NO_FILTERS, type DashboardFilterValue, type ProfileStatus };

/** Changes the applied filters from their latest value. */
export type FiltersChange = (update: (prev: DashboardFilterValue) => DashboardFilterValue) => void;

/** A lifecycle chip: a status key and its label. */
export interface StatusChoice {
  value: string;
  label: string;
}

/** Space between the Filters button and the panel, and between the panel and the window edge. */
const PANEL_GAP_PX = 8;

/** Tallest the wide-screen panel grows; its body scrolls past this. */
const PANEL_MAX_HEIGHT_PX = 560;

/** Where the panel sits on a wide screen: under the button, or over it when there is more room above. */
type PanelAnchor =
  | { right: number; maxHeight: number; top: number }
  | { right: number; maxHeight: number; bottom: number };

/** The `sm` breakpoint, from which the panel hangs under the button instead of being a bottom sheet. */
const DESKTOP_QUERY = '(min-width: 640px)';

/**
 * Counts the chosen filter values; the joining dates count as one.
 *
 * @param value - The applied filters.
 * @returns How many values are chosen.
 */
export function countActiveFilters(value: DashboardFilterValue): number {
  const dates = value.from !== '' || value.to !== '' ? 1 : 0;
  return value.statuses.length + value.profileStatuses.length + dates;
}

/** Adds `item` when absent and removes it when present, keeping the order of `order`. */
function toggled<T>(chosen: readonly T[], item: T, order: readonly T[]): T[] {
  const on = !chosen.includes(item);
  return order.filter((v) => (v === item ? on : chosen.includes(v)));
}

/** Where the panel sits on a wide screen; `null` on a phone, where it is a bottom sheet. */
function panelAnchor(button: HTMLElement | null): PanelAnchor | null {
  if (!button || !window.matchMedia(DESKTOP_QUERY).matches) return null;
  const rect = button.getBoundingClientRect();
  const right = window.innerWidth - rect.right;
  const below = window.innerHeight - rect.bottom - 2 * PANEL_GAP_PX;
  const above = rect.top - 2 * PANEL_GAP_PX;
  if (below >= above) {
    return {
      right,
      top: rect.bottom + PANEL_GAP_PX,
      maxHeight: Math.min(PANEL_MAX_HEIGHT_PX, below),
    };
  }
  return {
    right,
    bottom: window.innerHeight - rect.top + PANEL_GAP_PX,
    maxHeight: Math.min(PANEL_MAX_HEIGHT_PX, above),
  };
}

/**
 * The Filters button; it opens a panel whose choices apply as they are made.
 *
 * @param value - The applied filters.
 * @param statusChoices - The lifecycle statuses of this list.
 * @param onChange - Applies a change to the filters.
 */
export function DashboardFilters({
  value,
  statusChoices,
  onChange,
}: Readonly<{
  value: DashboardFilterValue;
  statusChoices: readonly StatusChoice[];
  onChange: FiltersChange;
}>) {
  const t = useTranslations('dashboard.filters');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const wasOpen = useRef(false);
  const active = countActiveFilters(value);

  useEffect(() => {
    if (wasOpen.current && !open) buttonRef.current?.focus();
    wasOpen.current = open;
  }, [open]);

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => setOpen((was) => !was)}
        aria-haspopup="dialog"
        aria-expanded={open}
        className={`inline-flex min-h-11 items-center gap-2 whitespace-nowrap rounded-[10px] border px-3 py-1.5 text-[13px] font-medium sm:min-h-0 ${
          active > 0
            ? 'border-(--bd-primary-100) bg-(--bd-primary-50) text-primary-700'
            : 'border-(--bd-border) bg-white text-ink-700 hover:bg-ink-50'
        }`}
      >
        <I.filter size={14} />
        {t('button')}
        {active > 0 && (
          <span className="grid h-[18px] min-w-[18px] place-items-center rounded-full bg-primary px-1 text-[11px] font-bold text-white">
            {active}
          </span>
        )}
      </button>
      {open && (
        <FilterPanel
          value={value}
          onChange={onChange}
          statusChoices={statusChoices}
          anchorRef={buttonRef}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}

function FilterPanel({
  value,
  onChange,
  statusChoices,
  anchorRef,
  onClose,
}: Readonly<{
  value: DashboardFilterValue;
  onChange: FiltersChange;
  statusChoices: readonly StatusChoice[];
  anchorRef: RefObject<HTMLElement | null>;
  onClose: () => void;
}>) {
  const t = useTranslations('dashboard.filters');
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const titleRef = useRef<HTMLHeadingElement | null>(null);
  const [anchor, setAnchor] = useState(() => panelAnchor(anchorRef.current));
  useDialogFocus(true, dialogRef, titleRef, onClose);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const place = () => setAnchor(panelAnchor(anchorRef.current));
    window.addEventListener('resize', place);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('resize', place);
    };
  }, [anchorRef]);

  const profileLabels: Record<ProfileStatus, string> = {
    live: t('lifecycle_live'),
    draft: t('lifecycle_draft'),
  };

  return createPortal(
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-[rgb(13_21_48/0.35)] sm:bg-transparent"
      />
      <dialog
        ref={dialogRef}
        open
        aria-modal="true"
        aria-labelledby={titleId}
        style={anchor ?? undefined}
        className="absolute inset-x-0 bottom-0 m-0 flex max-h-[85dvh] w-full max-w-none flex-col rounded-t-[16px] border-0 bg-white p-0 text-inherit shadow-2xl sm:inset-x-auto sm:bottom-auto sm:w-[340px] sm:rounded-[14px] sm:border sm:border-(--bd-border)"
      >
        <div className="flex items-center justify-between border-b border-(--bd-border) px-4 py-3">
          <h2
            ref={titleRef}
            id={titleId}
            tabIndex={-1}
            className="text-[14px] font-bold text-ink-900 outline-none"
          >
            {t('title')}
          </h2>
          <div className="-mr-2 flex items-center gap-2">
            <button
              type="button"
              onClick={() => onChange(() => NO_FILTERS)}
              className="min-h-11 rounded-md px-2 text-[12.5px] font-semibold text-ink-500 hover:underline sm:min-h-8"
            >
              {t('clear_all')}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label={t('close')}
              title={t('close')}
              className="grid h-11 w-11 place-items-center rounded-md text-ink-500 hover:bg-ink-50 hover:text-ink-900 sm:h-8 sm:w-8"
            >
              <X size={16} aria-hidden="true" />
            </button>
          </div>
        </div>
        <div className="flex flex-col gap-5 overflow-y-auto px-4 py-4">
          <FilterSection legend={t('section_lifecycle')}>
            {statusChoices.map((c) => (
              <Chip
                key={c.value}
                label={c.label}
                on={value.statuses.includes(c.value)}
                onToggle={() =>
                  onChange((prev) => ({
                    ...prev,
                    statuses: toggled(
                      prev.statuses,
                      c.value,
                      statusChoices.map((s) => s.value),
                    ),
                  }))
                }
              />
            ))}
          </FilterSection>
          <FilterSection legend={t('section_profile_status')}>
            {PROFILE_STATUSES.map((status) => (
              <Chip
                key={status}
                label={profileLabels[status]}
                on={value.profileStatuses.includes(status)}
                onToggle={() =>
                  onChange((prev) => ({
                    ...prev,
                    profileStatuses: toggled(prev.profileStatuses, status, PROFILE_STATUSES),
                  }))
                }
              />
            ))}
          </FilterSection>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-400">
              {t('section_date_joined')}
            </legend>
            <div className="grid grid-cols-2 gap-2">
              <DateField
                label={t('date_from')}
                value={value.from}
                max={value.to}
                onDay={(from) => onChange((prev) => ({ ...prev, from }))}
              />
              <DateField
                label={t('date_to')}
                value={value.to}
                min={value.from}
                onDay={(to) => onChange((prev) => ({ ...prev, to }))}
              />
            </div>
          </fieldset>
        </div>
      </dialog>
    </div>,
    document.body,
  );
}

/**
 * A joining-date box; it applies a day once it is complete and in range, and an emptied box at once.
 *
 * A half-typed day reads as an empty value with `validity.badInput`, which applies nothing.
 *
 * @param value - The applied day, or an empty string.
 * @param onDay - Applies a day, or an empty string for no limit.
 */
function DateField({
  label,
  value,
  min = '',
  max = '',
  onDay,
}: Readonly<{
  label: string;
  value: string;
  min?: string;
  max?: string;
  onDay: (day: string) => void;
}>) {
  const id = useId();
  const [text, setText] = useState(value);
  const [shown, setShown] = useState(value);
  if (value !== shown) {
    setShown(value);
    setText(value);
  }
  const inRange = (day: string) => (!min || day >= min) && (!max || day <= max);
  return (
    <label htmlFor={id} className="flex flex-col gap-1 text-[12px] text-ink-500">
      {label}
      <input
        id={id}
        type="date"
        className="bd-input min-h-11 w-full px-2 py-1.5 text-[13px] sm:min-h-0"
        value={text}
        min={min || undefined}
        max={max || undefined}
        onChange={(e) => {
          const next = e.target.value;
          setText(next);
          const cleared = next === '' && !e.target.validity.badInput;
          if (cleared || (isJoinDay(next) && inRange(next))) {
            if (next !== value) onDay(next);
          }
        }}
      />
    </label>
  );
}

function FilterSection({ legend, children }: Readonly<{ legend: string; children: ReactNode }>) {
  return (
    <fieldset className="m-0 min-w-0 border-0 p-0">
      <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-400">
        {legend}
      </legend>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </fieldset>
  );
}

function Chip({
  label,
  on,
  onToggle,
}: Readonly<{ label: string; on: boolean; onToggle: () => void }>) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={onToggle}
      className={`min-h-11 rounded-full border px-3 py-1 text-[12.5px] font-medium sm:min-h-0 ${
        on
          ? 'border-primary bg-primary text-white'
          : 'border-(--bd-border) bg-white text-ink-600 hover:bg-ink-50'
      }`}
    >
      {label}
    </button>
  );
}
