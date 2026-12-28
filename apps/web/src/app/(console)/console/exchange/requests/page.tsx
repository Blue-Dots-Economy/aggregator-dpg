/**
 * Requests: those waiting for approval, and every request sent or received.
 * Needs capability `exchange.operate` and the Exchange feature.
 */

import { getTranslations } from 'next-intl/server';
import { consoleRead } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { ExchangeRequestListSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink } from '@/components/console/ConsoleUi';
import { PendingRequestCard } from '@/components/console/exchange/PendingRequestCard';
import { RequestCard } from '@/components/console/exchange/RequestCard';

export default async function ExchangeRequestsPage() {
  await requireExchangeOperator();
  const t = await getTranslations('console.exchange');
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
        <section className="flex flex-col gap-3" aria-labelledby="all-heading">
          <h2 id="all-heading" className="font-display font-bold text-[16px] text-ink-900">
            {t('requests.all')}
          </h2>
          {requests.length === 0 ? (
            <p className="text-[13.5px] text-ink-500">{t('requests.empty')}</p>
          ) : (
            <div className="grid gap-4 lg:grid-cols-2">
              {requests.map((r) => (
                <RequestCard key={r.requestId} request={r} />
              ))}
            </div>
          )}
        </section>
      </div>
    </>
  );
}
