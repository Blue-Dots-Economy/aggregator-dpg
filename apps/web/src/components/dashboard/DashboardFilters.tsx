'use client';

/** The participant list's Filters button and its "All filters" panel. */

import { useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { createPortal } from 'react-dom';
import { useTranslations } from 'next-intl';
import { I } from '@/icons';
import { Button } from '@/components/ui/Button';
import { useDialogFocus } from '@/hooks/useDialogFocus';

/** The profile-status values the panel offers; `all` means no limit. */
export type ProfileStatusFilter = 'all' | 'draft' | 'live';

/** The list filters; `all` and empty strings mean no limit. */
export interface DashboardFilterValue {
  status: string;
  profileStatus: ProfileStatusFilter;
  from: string;
  to: string;
}

/** No filter. */
export const NO_FILTERS: DashboardFilterValue = {
  status: 'all',
  profileStatus: 'all',
  from: '',
  to: '',
};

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
 * Counts the filters in use; the joining dates count as one.
 *
 * @param value - The applied filters.
 * @returns How many filters are set.
 */
export function countActiveFilters(value: DashboardFilterValue): number {
  return [
    value.status !== 'all',
    value.profileStatus !== 'all',
    value.from !== '' || value.to !== '',
  ].filter(Boolean).length;
}

/** Where the panel sits on a wide screen; `null` on a phone, where it is a bottom sheet. */
function panelAnchor(button: HTMLElement | null): PanelAnchor | null {
  if (!button || !window.matchMedia(DESKTOP_QUERY).matches) return null;
  const rect = button.getBoundingClientRect();
  const right = window.innerWidth - rect.right;
  const below = window.innerHeight - rect.bottom - 2 * PANEL_GAP_PX;
  const above = rect.top - 2 * PANEL_GAP_PX;
  if (below >= above) {
    return { right, top: rect.bottom + PANEL_GAP_PX, maxHeight: Math.min(PANEL_MAX_HEIGHT_PX, below) };
  }
  return {
    right,
    bottom: window.innerHeight - rect.top + PANEL_GAP_PX,
    maxHeight: Math.min(PANEL_MAX_HEIGHT_PX, above),
  };
}

/**
 * The Filters button; it opens a panel whose choices apply only on Apply.
 *
 * @param value - The applied filters.
 * @param statusChoices - The lifecycle statuses of this list.
 * @param onApply - Called with the new filters when Apply is pressed.
 */
export function DashboardFilters({
  value,
  statusChoices,
  onApply,
}: Readonly<{
  value: DashboardFilterValue;
  statusChoices: readonly StatusChoice[];
  onApply: (next: DashboardFilterValue) => void;
}>) {
  const t = useTranslations('dashboard.filters');
  const buttonRef = useRef<HTMLButtonElement | null>(null);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState(value);
  const active = countActiveFilters(value);

  const openPanel = () => {
    setDraft(value);
    setOpen(true);
  };

  return (
    <>
      <button
        ref={buttonRef}
        type="button"
        onClick={() => (open ? setOpen(false) : openPanel())}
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
          draft={draft}
          onDraftChange={setDraft}
          statusChoices={statusChoices}
          anchorRef={buttonRef}
          onCancel={() => setOpen(false)}
          onApply={() => {
            setOpen(false);
            onApply(draft);
          }}
        />
      )}
    </>
  );
}

function FilterPanel({
  draft,
  onDraftChange,
  statusChoices,
  anchorRef,
  onCancel,
  onApply,
}: Readonly<{
  draft: DashboardFilterValue;
  onDraftChange: (next: DashboardFilterValue) => void;
  statusChoices: readonly StatusChoice[];
  anchorRef: RefObject<HTMLElement | null>;
  onCancel: () => void;
  onApply: () => void;
}>) {
  const t = useTranslations('dashboard.filters');
  const titleId = useId();
  const fromId = useId();
  const toId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const clearRef = useRef<HTMLButtonElement | null>(null);
  const [anchor, setAnchor] = useState(() => panelAnchor(anchorRef.current));
  useDialogFocus(true, dialogRef, clearRef, onCancel);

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

  const profileChoices: { value: Exclude<ProfileStatusFilter, 'all'>; label: string }[] = [
    { value: 'live', label: t('lifecycle_live') },
    { value: 'draft', label: t('lifecycle_draft') },
  ];

  return createPortal(
    <div className="fixed inset-0 z-50">
      <button
        type="button"
        tabIndex={-1}
        aria-hidden="true"
        onClick={onCancel}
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
          <h2 id={titleId} className="text-[14px] font-bold text-ink-900">
            {t('title')}
          </h2>
          <button
            ref={clearRef}
            type="button"
            onClick={() => onDraftChange(NO_FILTERS)}
            className="min-h-11 text-[12.5px] font-semibold text-ink-500 hover:underline sm:min-h-0"
          >
            {t('clear_all')}
          </button>
        </div>
        <div className="flex flex-col gap-5 overflow-y-auto px-4 py-4">
          <FilterSection legend={t('section_lifecycle')}>
            {statusChoices.map((c) => (
              <Chip
                key={c.value}
                label={c.label}
                on={draft.status === c.value}
                onToggle={(on) => onDraftChange({ ...draft, status: on ? c.value : 'all' })}
              />
            ))}
          </FilterSection>
          <FilterSection legend={t('section_profile_status')}>
            {profileChoices.map((c) => (
              <Chip
                key={c.value}
                label={c.label}
                on={draft.profileStatus === c.value}
                onToggle={(on) => onDraftChange({ ...draft, profileStatus: on ? c.value : 'all' })}
              />
            ))}
          </FilterSection>
          <fieldset className="m-0 min-w-0 border-0 p-0">
            <legend className="mb-2 text-[11px] font-semibold uppercase tracking-[.06em] text-ink-400">
              {t('section_date_joined')}
            </legend>
            <div className="grid grid-cols-2 gap-2">
              <label htmlFor={fromId} className="flex flex-col gap-1 text-[12px] text-ink-500">
                {t('date_from')}
                <input
                  id={fromId}
                  type="date"
                  className="bd-input min-h-11 w-full px-2 py-1.5 text-[13px] sm:min-h-0"
                  value={draft.from}
                  max={draft.to || undefined}
                  onChange={(e) => onDraftChange({ ...draft, from: e.target.value })}
                />
              </label>
              <label htmlFor={toId} className="flex flex-col gap-1 text-[12px] text-ink-500">
                {t('date_to')}
                <input
                  id={toId}
                  type="date"
                  className="bd-input min-h-11 w-full px-2 py-1.5 text-[13px] sm:min-h-0"
                  value={draft.to}
                  min={draft.from || undefined}
                  onChange={(e) => onDraftChange({ ...draft, to: e.target.value })}
                />
              </label>
            </div>
          </fieldset>
        </div>
        <div className="flex justify-end gap-2 border-t border-(--bd-border) px-4 py-3">
          <Button kind="ghost" onClick={onCancel} className="min-h-11 sm:min-h-0">
            {t('cancel')}
          </Button>
          <Button kind="primary" onClick={onApply} className="min-h-11 sm:min-h-0">
            {t('apply')}
          </Button>
        </div>
      </dialog>
    </div>,
    document.body,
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
}: Readonly<{ label: string; on: boolean; onToggle: (on: boolean) => void }>) {
  return (
    <button
      type="button"
      aria-pressed={on}
      onClick={() => onToggle(!on)}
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
