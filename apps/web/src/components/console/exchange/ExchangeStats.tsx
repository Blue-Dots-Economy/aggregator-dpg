/**
 * Four tiles at the top of an exchange's page: how many packs we copy from it,
 * how many it copies from us, since when it is connected, and how many
 * mappings there are. Only data the page already has.
 */

import type { ReactNode } from 'react';
import { useFormatter, useTranslations } from 'next-intl';

function Tile({ label, children }: Readonly<{ label: string; children: ReactNode }>) {
  return (
    <div className="bd-card bd-shadow min-w-0 p-4">
      <dt className="text-[12px] font-medium text-(--bd-fg-muted)">{label}</dt>
      <dd className="mt-1 font-display text-[20px] font-bold leading-tight text-ink-900">
        {children}
      </dd>
    </div>
  );
}

/**
 * @param props.weCopy - Number of packs we copy from the exchange.
 * @param props.theyCopy - Number of packs it copies from us.
 * @param props.since - ISO time of the first successful connection, or null when unknown.
 * @param props.mappings - Number of saved mappings.
 */
export function ExchangeStats({
  weCopy,
  theyCopy,
  since,
  mappings,
}: Readonly<{ weCopy: number; theyCopy: number; since: string | null; mappings: number }>) {
  const t = useTranslations('console.exchange.stats');
  const format = useFormatter();
  const sinceDate = since ? new Date(since) : null;
  const sinceOk = sinceDate !== null && !Number.isNaN(sinceDate.getTime());
  return (
    <dl className="grid grid-cols-2 gap-4 lg:grid-cols-4">
      <Tile label={t('we_copy')}>{t('packs', { count: weCopy })}</Tile>
      <Tile label={t('they_copy')}>
        {theyCopy === 0 ? (
          <span className="text-ink-400">{t('none')}</span>
        ) : (
          t('packs', { count: theyCopy })
        )}
      </Tile>
      <Tile label={t('since')}>
        {sinceOk ? (
          <time dateTime={since ?? undefined} title={since ?? undefined}>
            {format.dateTime(sinceDate, { dateStyle: 'medium' })}
          </time>
        ) : (
          <span className="text-ink-400">—</span>
        )}
      </Tile>
      <Tile label={t('mappings')}>{mappings}</Tile>
    </dl>
  );
}
