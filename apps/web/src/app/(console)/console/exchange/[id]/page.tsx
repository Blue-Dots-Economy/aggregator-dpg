/**
 * One exchange: paused syncs, key facts, data flow, actions and history. Needs capability
 * `exchange.operate` and the Exchange feature.
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { consoleRead } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { connectedSince, isExchangeId } from '@/lib/exchange-packs';
import { ExchangeEventListSchema, ExchangeSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink, ConsoleSection, EmptyState } from '@/components/console/ConsoleUi';
import { ExchangeActions } from '@/components/console/exchange/ExchangeActions';
import { ExchangeStats } from '@/components/console/exchange/ExchangeStats';
import { ExchangeStatePill, Fingerprint } from '@/components/console/exchange/ExchangeUi';
import { HistoryTimeline } from '@/components/console/exchange/HistoryTimeline';
import { MappingsPanel } from '@/components/console/exchange/MappingsPanel';
import {
  MAPPINGS_ANCHOR,
  SchemaChecksBanner,
} from '@/components/console/exchange/SchemaChecksBanner';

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
  const t = await getTranslations('console.exchange');
  const key = encodeURIComponent(id);
  const [exchange, events] = await Promise.all([
    consoleRead(`/v1/exchange/exchanges/${key}`, ExchangeSchema),
    consoleRead(`/v1/exchange/events?exchangeId=${key}`, ExchangeEventListSchema),
  ]);
  const since = connectedSince(events);
  return (
    <>
      <BackLink href={EXCHANGE_HREF}>{t('detail.back')}</BackLink>
      <Topbar
        title={exchange.name}
        subtitle={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ExchangeStatePill status={exchange.status} />
            <span className="font-mono text-[12.5px]">{exchange.id}</span>
            {exchange.descriptorRevision === undefined ? null : (
              <span>· {t('detail.revision_short', { revision: exchange.descriptorRevision })}</span>
            )}
            {exchange.keyFingerprint ? (
              <>
                <span aria-hidden>·</span>
                <Fingerprint value={exchange.keyFingerprint} />
              </>
            ) : null}
          </span>
        }
        right={
          <ExchangeActions
            id={exchange.id}
            status={exchange.status}
            canSync={exchange.source.length > 0}
          />
        }
      />
      <div className="flex flex-col gap-4">
        <SchemaChecksBanner id={exchange.id} peer={exchange.name} checks={exchange.schemaChecks} />
        <ExchangeStats
          weCopy={exchange.source.length}
          theyCopy={exchange.requester.length}
          since={since}
          mappings={exchange.schemaMappings.length}
        />
        <div id={MAPPINGS_ANCHOR} className="scroll-mt-4">
          <ConsoleSection title={t('detail.flow')}>
            <MappingsPanel
              id={exchange.id}
              packs={exchange.source}
              mappings={exchange.schemaMappings}
            />
          </ConsoleSection>
        </div>
        <ConsoleSection title={t('detail.history')}>
          {events.length === 0 ? (
            <EmptyState>{t('detail.history_empty')}</EmptyState>
          ) : (
            <HistoryTimeline events={events} peer={exchange.name} now={new Date()} />
          )}
        </ConsoleSection>
      </div>
    </>
  );
}
