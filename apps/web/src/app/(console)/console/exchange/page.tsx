/**
 * Exchanges: the other exchanges this one copies from, or that copy from it.
 * Needs capability `exchange.operate` and the Exchange feature.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { consoleRead } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { ExchangeListSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { ConsoleSection, EmptyState } from '@/components/console/ConsoleUi';
import { buttonClass } from '@/components/ui/button-class';
import { ExchangeStatePill, PackList } from '@/components/console/exchange/ExchangeUi';

export default async function ExchangesPage() {
  await requireExchangeOperator();
  const t = await getTranslations('console.exchange');
  const exchanges = await consoleRead('/v1/exchange/exchanges', ExchangeListSchema);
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
            <Link href={`${EXCHANGE_HREF}/connect`} className={buttonClass('primary')}>
              {t('list.connect')}
            </Link>
          </div>
        }
      />
      <ConsoleSection flush>
        {exchanges.length === 0 ? (
          <EmptyState>{t('list.empty')}</EmptyState>
        ) : (
          <table className="bd-table">
            <thead>
              <tr>
                <th>{t('list.col_exchange')}</th>
                <th>{t('list.col_status')}</th>
                <th>{t('list.col_copy_from')}</th>
                <th>{t('list.col_copied_by')}</th>
                <th />
              </tr>
            </thead>
            <tbody>
              {exchanges.map((e) => (
                <tr key={e.id}>
                  <td>
                    <span className="block font-semibold text-ink-900">{e.name}</span>
                    <span className="block font-mono text-[12px] text-ink-500">{e.id}</span>
                  </td>
                  <td>
                    <ExchangeStatePill status={e.status} />
                  </td>
                  <td>
                    <PackList packs={e.source} />
                  </td>
                  <td>
                    <PackList packs={e.requester} />
                  </td>
                  <td>
                    <Link
                      href={`${EXCHANGE_HREF}/${encodeURIComponent(e.id)}`}
                      aria-label={t('list.open_named', { name: e.name })}
                      className={buttonClass('soft')}
                    >
                      {t('list.open')}
                    </Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </ConsoleSection>
    </>
  );
}
