/**
 * One exchange: facts, mappings, actions and history. Needs capability
 * `exchange.operate` and the Exchange feature.
 */

import { notFound } from 'next/navigation';
import { getFormatter, getTranslations } from 'next-intl/server';
import { consoleRead } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { PEER_ACTOR, formatTime, isExchangeId } from '@/lib/exchange-packs';
import { ExchangeEventListSchema, ExchangeSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink, ConsoleSection, DetailList, EmptyState } from '@/components/console/ConsoleUi';
import { ExchangeActions } from '@/components/console/exchange/ExchangeActions';
import { ExchangeStatePill, PackList } from '@/components/console/exchange/ExchangeUi';
import { MappingsPanel } from '@/components/console/exchange/MappingsPanel';

/** The URL-decoded segment; a malformed one reads as empty, which no id is. */
function decodeSegment(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    return '';
  }
}

export default async function ExchangeDetailPage({
  params,
}: Readonly<{ params: Promise<{ id: string }> }>) {
  await requireExchangeOperator();
  const { id: raw } = await params;
  const id = decodeSegment(raw);
  if (!isExchangeId(id)) notFound();
  const [t, format] = await Promise.all([getTranslations('console.exchange'), getFormatter()]);
  const key = encodeURIComponent(id);
  const [exchange, events] = await Promise.all([
    consoleRead(`/v1/exchange/exchanges/${key}`, ExchangeSchema),
    consoleRead(`/v1/exchange/events?exchangeId=${key}`, ExchangeEventListSchema),
  ]);
  return (
    <>
      <BackLink href={EXCHANGE_HREF}>{t('detail.back')}</BackLink>
      <Topbar
        title={exchange.name}
        subtitle={<ExchangeStatePill status={exchange.status} />}
        right={<ExchangeActions id={exchange.id} status={exchange.status} />}
      />
      <div className="flex flex-col gap-4">
        <ConsoleSection title={t('detail.facts')}>
          <DetailList
            items={[
              { label: t('detail.id'), value: <span className="font-mono">{exchange.id}</span> },
              {
                label: t('detail.fingerprint'),
                value: (
                  <span className="font-mono text-[12.5px]">{exchange.keyFingerprint ?? '—'}</span>
                ),
              },
              { label: t('detail.revision'), value: exchange.descriptorRevision ?? '—' },
              { label: t('detail.copy_from'), value: <PackList packs={exchange.source} /> },
              { label: t('detail.copied_by'), value: <PackList packs={exchange.requester} /> },
            ]}
          />
        </ConsoleSection>
        <ConsoleSection title={t('detail.mappings')}>
          <MappingsPanel
            id={exchange.id}
            packs={exchange.source}
            mappings={exchange.schemaMappings}
          />
        </ConsoleSection>
        <ConsoleSection title={t('detail.history')} flush>
          {events.length === 0 ? (
            <EmptyState>{t('detail.history_empty')}</EmptyState>
          ) : (
            <table className="bd-table">
              <thead>
                <tr>
                  <th>{t('detail.col_time')}</th>
                  <th>{t('detail.col_action')}</th>
                  <th>{t('detail.col_by')}</th>
                  <th>{t('detail.col_status')}</th>
                  <th>{t('detail.col_result')}</th>
                </tr>
              </thead>
              <tbody>
                {events.map((e) => (
                  <tr key={`${e.time}-${e.action}-${e.requestId ?? ''}`}>
                    <td className="whitespace-nowrap">{formatTime(format, e.time)}</td>
                    <td>{e.action.replaceAll('_', ' ')}</td>
                    <td>
                      {e.actor === PEER_ACTOR ? t('detail.by_peer', { id: e.exchangeId }) : e.actor}
                    </td>
                    <td>
                      {e.statusBefore || e.statusAfter
                        ? `${e.statusBefore ?? ''} → ${e.statusAfter ?? ''}`
                        : ''}
                    </td>
                    <td className={e.error ? 'text-rose-700' : undefined}>
                      {e.error ? e.error : e.result}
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
