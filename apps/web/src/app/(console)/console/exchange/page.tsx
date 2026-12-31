/**
 * Exchanges: the other exchanges this one copies from, or that copy from it.
 * Needs capability `exchange.operate` and the Exchange feature.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { consoleRead, consoleReadOptional } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { I } from '@/icons';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { ExchangeListSchema, ExchangeSelfSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { Button } from '@/components/ui/Button';
import { buttonClass } from '@/components/ui/button-class';
import { ExchangeCard } from '@/components/console/exchange/ExchangeCard';
import { SelfPanel } from '@/components/console/exchange/SelfPanel';

export default async function ExchangesPage() {
  await requireExchangeOperator();
  const t = await getTranslations('console.exchange');
  const [exchanges, self] = await Promise.all([
    consoleRead('/v1/exchange/exchanges', ExchangeListSchema),
    // Null (publishing not configured, or not readable) hides the panel and does not block Connect.
    consoleReadOptional('/v1/exchange/self', ExchangeSelfSchema),
  ]);
  const connectBlocked = self !== null && !self.published;
  return (
    <>
      <Topbar
        title={t('title')}
        subtitle={t('list.subtitle')}
        right={
          <div className="flex gap-2">
            <Link href={`${EXCHANGE_HREF}/requests`} className={buttonClass('ghost')}>
              {t('list.requests')}
            </Link>
            {connectBlocked ? (
              <Button disabled>{t('list.connect')}</Button>
            ) : (
              <Link href={`${EXCHANGE_HREF}/connect`} className={buttonClass('primary')}>
                {t('list.connect')}
              </Link>
            )}
          </div>
        }
      />
      {connectBlocked ? (
        <p role="note" className="mb-4 text-[13px] text-ink-500">
          {t('self.connect_blocked')}
        </p>
      ) : null}
      {self ? (
        <div className="mb-4">
          <SelfPanel self={self} />
        </div>
      ) : null}
      {exchanges.length === 0 ? (
        <section className="bd-card bd-shadow flex flex-col items-center gap-3 px-6 py-12 text-center">
          <span className="grid h-12 w-12 place-items-center rounded-full bg-(--bd-primary-50) text-primary-600">
            <I.link size={22} aria-hidden />
          </span>
          <h2 className="font-display text-[16px] font-bold text-ink-900">
            {t('list.empty_title')}
          </h2>
          <p className="max-w-sm text-[13.5px] text-ink-500">{t('list.empty')}</p>
          {connectBlocked ? null : (
            <Link href={`${EXCHANGE_HREF}/connect`} className={buttonClass('primary')}>
              {t('list.connect')}
            </Link>
          )}
        </section>
      ) : (
        <section aria-labelledby="connected-heading" className="flex flex-col gap-3">
          <h2 id="connected-heading" className="font-display text-[16px] font-bold text-ink-900">
            {t('list.connected')}
          </h2>
          <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
            {exchanges.map((e) => (
              <ExchangeCard key={e.id} exchange={e} />
            ))}
          </div>
        </section>
      )}
    </>
  );
}
