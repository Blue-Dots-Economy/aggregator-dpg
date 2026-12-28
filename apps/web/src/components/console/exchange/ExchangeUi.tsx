/**
 * Small pieces the Exchange pages share: pills (state, pack), a shortened
 * key fingerprint with a copy button, and a section heading. No client state
 * of their own, so they render in server and client components alike.
 */

import type { ReactNode } from 'react';
import { useTranslations } from 'next-intl';
import { cn } from '@/lib/cn';
import { packLabel, shortFingerprint } from '@/lib/exchange-packs';
import { CopyButton } from './CopyButton';

/** The colour of a pill; every one has a dark-mode counterpart. */
export type Tone = 'green' | 'amber' | 'red' | 'blue' | 'grey';

const TONE: Readonly<Record<Tone, { pill: string; dot: string }>> = {
  green: {
    pill: 'bg-(--bd-tint-emerald) text-emerald-700 dark:text-emerald-300',
    dot: 'bg-emerald-500',
  },
  amber: {
    pill: 'bg-(--bd-tint-amber) text-amber-700 dark:text-amber-300',
    dot: 'bg-amber-500',
  },
  red: { pill: 'bg-(--bd-tint-rose) text-rose-700 dark:text-rose-300', dot: 'bg-rose-500' },
  blue: {
    pill: 'bg-(--bd-tint-primary) text-primary-600 dark:text-indigo-300',
    dot: 'bg-primary',
  },
  grey: { pill: 'bg-ink-100 text-ink-600', dot: 'bg-ink-400' },
};

/** The tone of each request or exchange state. */
const STATE_TONE: Readonly<Record<string, Tone>> = {
  active: 'green',
  granted: 'green',
  suspended: 'amber',
  pending: 'amber',
  inactive: 'red',
  denied: 'red',
  expired: 'grey',
  withdrawn: 'grey',
};

/**
 * A coloured pill with a dot.
 *
 * @param props.tone - Its colour.
 * @param props.children - Its text.
 */
export function Pill({
  tone,
  testId,
  children,
}: Readonly<{ tone: Tone; testId?: string; children: ReactNode }>) {
  const s = TONE[tone];
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11.5px] font-semibold whitespace-nowrap',
        s.pill,
      )}
    >
      <span className={cn('h-1.5 w-1.5 rounded-full', s.dot)} aria-hidden />
      {children}
    </span>
  );
}

/**
 * An exchange or request state as a coloured pill.
 *
 * @param props.status - The state, e.g. `active` or `pending`; an unknown one shows as is.
 */
export function ExchangeStatePill({ status }: Readonly<{ status: string }>) {
  const t = useTranslations('console.exchange.state');
  return (
    <Pill tone={STATE_TONE[status] ?? 'grey'} testId="exchange-state">
      {t.has(status) ? t(status) : status}
    </Pill>
  );
}

const PACK_PILL =
  'inline-flex max-w-full items-center rounded-full border border-(--bd-border) bg-(--bd-primary-50) px-2.5 py-1 text-[12.5px] font-medium text-ink-800';

/**
 * One schema pack as a pill with a readable name and the full path as its title.
 *
 * @param props.pack - The pack URL.
 */
export function PackPill({ pack }: Readonly<{ pack: string }>) {
  return (
    <span title={pack} className={cn(PACK_PILL, 'truncate')}>
      {packLabel(pack)}
    </span>
  );
}

/**
 * Schema packs as pills, or a muted line when there are none.
 *
 * @param props.packs - Pack URLs.
 * @param props.empty - What to say for none; defaults to "None".
 */
export function PackList({ packs, empty }: Readonly<{ packs: readonly string[]; empty?: string }>) {
  const t = useTranslations('console.exchange');
  if (packs.length === 0) return <span className="text-ink-400">{empty ?? t('pack_none')}</span>;
  return (
    <ul className="flex flex-wrap gap-1.5">
      {packs.map((p) => (
        <li key={p} className="max-w-full">
          <PackPill pack={p} />
        </li>
      ))}
    </ul>
  );
}

/**
 * A key fingerprint shortened to its first 6 and last 4 characters, the full
 * value in its title, with a copy button.
 *
 * @param props.value - The full fingerprint.
 */
export function Fingerprint({ value }: Readonly<{ value: string }>) {
  const t = useTranslations('console.exchange.copy');
  return (
    <span className="inline-flex items-center gap-1">
      <span title={value} className="font-mono text-[12.5px]">
        {shortFingerprint(value)}
      </span>
      <CopyButton value={value} label={t('fingerprint')} />
    </span>
  );
}

/**
 * A small uppercase-free caption above a value.
 *
 * @param props.children - The caption.
 */
export function Caption({ children }: Readonly<{ children: ReactNode }>) {
  return <p className="text-[12px] font-medium text-(--bd-fg-muted)">{children}</p>;
}
