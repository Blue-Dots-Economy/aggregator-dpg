/**
 * A connected exchange as a card: name, id, state, what we copy from it and
 * what it copies from us (as pills), and an Open link.
 */

import Link from 'next/link';
import { useTranslations } from 'next-intl';
import { buttonClass } from '@/components/ui/button-class';
import { I } from '@/icons';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import type { Exchange } from '@/lib/exchange-schemas';
import { Caption, ExchangeStatePill, PackList } from './ExchangeUi';

export function ExchangeCard({ exchange }: Readonly<{ exchange: Exchange }>) {
  const t = useTranslations('console.exchange.list');
  return (
    <article className="bd-card bd-shadow flex flex-col gap-4 p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display text-[16px] font-bold text-ink-900 wrap-break-word">
            {exchange.name}
          </h3>
          <p className="mt-0.5 font-mono text-[12px] text-ink-500 break-all">{exchange.id}</p>
        </div>
        <ExchangeStatePill status={exchange.status} />
      </header>
      <div className="flex flex-col gap-3">
        <div className="flex flex-col gap-1.5">
          <Caption>{t('we_copy')}</Caption>
          <PackList packs={exchange.source} empty={t('nothing_yet')} />
        </div>
        <div className="flex flex-col gap-1.5">
          <Caption>{t('they_copy')}</Caption>
          <PackList packs={exchange.requester} empty={t('nothing_yet')} />
        </div>
      </div>
      <div className="mt-auto">
        <Link
          href={`${EXCHANGE_HREF}/${encodeURIComponent(exchange.id)}`}
          aria-label={t('open_named', { name: exchange.name })}
          className={buttonClass('soft')}
        >
          {t('open')}
          <I.arrowR size={14} aria-hidden />
        </Link>
      </div>
    </article>
  );
}
