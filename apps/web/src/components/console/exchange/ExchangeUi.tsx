/**
 * Small pieces the Exchange pages share: a status pill and a list of packs.
 */

import { useTranslations } from 'next-intl';
import { shortPack } from '@/lib/exchange-packs';

const GREEN = { dot: '#10B981', bg: '#ECFDF5', text: '#047857' };
const AMBER = { dot: '#F59E0B', bg: '#FFFBEB', text: '#B45309' };
const RED = { dot: '#F43F5E', bg: '#FFF1F2', text: '#BE123C' };
const GREY = { dot: '#94A3B8', bg: '#F1F5F9', text: '#475569' };

const PILL: Readonly<Record<string, typeof GREEN>> = {
  active: GREEN,
  granted: GREEN,
  suspended: AMBER,
  pending: AMBER,
  inactive: RED,
  denied: RED,
  expired: GREY,
};

/**
 * An exchange or request state as a coloured pill.
 *
 * @param props.status - The state, e.g. `active` or `pending`; an unknown one shows as is.
 */
export function ExchangeStatePill({ status }: Readonly<{ status: string }>) {
  const t = useTranslations('console.exchange.state');
  const s = PILL[status] ?? GREY;
  return (
    <span
      data-testid="exchange-state"
      className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-full text-[11.5px] font-semibold whitespace-nowrap"
      style={{ background: s.bg, color: s.text }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ background: s.dot }} />
      {t.has(status) ? t(status) : status}
    </span>
  );
}

/**
 * Schema packs as short names, each with its full URL as the tooltip.
 *
 * @param props.packs - Pack URLs.
 */
export function PackList({ packs }: Readonly<{ packs: readonly string[] }>) {
  const t = useTranslations('console.exchange');
  if (packs.length === 0) return <span className="text-ink-400">{t('pack_none')}</span>;
  return (
    <ul className="flex flex-col gap-0.5">
      {packs.map((p) => (
        <li key={p} title={p} className="font-mono text-[12.5px] text-ink-700 break-all">
          {shortPack(p)}
        </li>
      ))}
    </ul>
  );
}
