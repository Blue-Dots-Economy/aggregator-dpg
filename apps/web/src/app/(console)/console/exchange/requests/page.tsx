/**
 * Requests: those waiting for approval, and every request sent or received.
 * Needs capability `exchange.operate` and the Exchange feature.
 */

import { getFormatter, getTranslations } from 'next-intl/server';
import { consoleRead } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { canResend, formatTime } from '@/lib/exchange-packs';
import { ExchangeRequestListSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink, ConsoleSection, EmptyState } from '@/components/console/ConsoleUi';
import { ExchangeStatePill, PackList } from '@/components/console/exchange/ExchangeUi';
import { PendingRequestCard } from '@/components/console/exchange/PendingRequestCard';
import { ResendRequestButton } from '@/components/console/exchange/ResendRequestButton';

export default async function ExchangeRequestsPage() {
  await requireExchangeOperator();
  const [t, format] = await Promise.all([getTranslations('console.exchange'), getFormatter()]);
  const requests = await consoleRead('/v1/exchange/requests', ExchangeRequestListSchema);
  const waiting = requests.filter((r) => r.direction === 'incoming' && r.state === 'pending');
  return (
    <>
      <BackLink href={EXCHANGE_HREF}>{t('detail.back')}</BackLink>
      <Topbar title={t('list.requests')} subtitle={t('requests.subtitle')} />
      <div className="flex flex-col gap-6">
        <section className="flex flex-col gap-3" aria-labelledby="waiting-heading">
          <h2 id="waiting-heading" className="font-display font-bold text-[16px] text-ink-900">
            {t('requests.waiting')}
          </h2>
          {waiting.length === 0 ? (
            <p className="text-[13.5px] text-ink-500">{t('requests.waiting_empty')}</p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {waiting.map((r) => (
                <PendingRequestCard key={r.requestId} request={r} />
              ))}
            </div>
          )}
        </section>
        <ConsoleSection title={t('requests.all')} flush>
          {requests.length === 0 ? (
            <EmptyState>{t('requests.empty')}</EmptyState>
          ) : (
            <table className="bd-table">
              <thead>
                <tr>
                  <th>{t('requests.col_exchange')}</th>
                  <th>{t('requests.col_direction')}</th>
                  <th>{t('requests.col_state')}</th>
                  <th>{t('requests.col_packs')}</th>
                  <th>{t('requests.col_issued')}</th>
                  <th>{t('requests.col_delivery')}</th>
                </tr>
              </thead>
              <tbody>
                {requests.map((r) => (
                  <tr key={r.requestId}>
                    <td className="font-mono text-[12.5px]">{r.peer}</td>
                    <td>
                      {t(`direction.${r.direction === 'incoming' ? 'incoming' : 'outgoing'}`)}
                    </td>
                    <td>
                      <ExchangeStatePill status={r.state} />
                    </td>
                    <td>
                      <PackList packs={r.state === 'granted' ? r.grantedPacks : r.schemaPacks} />
                    </td>
                    <td className="whitespace-nowrap">{formatTime(format, r.issuedAt)}</td>
                    <td>
                      {r.deliveryError ? (
                        <span className="block text-[12.5px] text-rose-700">{r.deliveryError}</span>
                      ) : r.deliveredAt ? (
                        <span className="text-[12.5px] text-emerald-700">
                          {t('requests.delivered')}
                        </span>
                      ) : null}
                      {canResend(r) ? (
                        <ResendRequestButton requestId={r.requestId} peer={r.peer} />
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          )}
        </ConsoleSection>
      </div>
    </>
  );
}
