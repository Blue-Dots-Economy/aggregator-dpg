/**
 * Connect: ask another exchange for its packs. Needs capability
 * `exchange.operate` and the Exchange feature. Shows a note instead of the
 * form until this exchange is published.
 */

import { getTranslations } from 'next-intl/server';
import { consoleReadOptional } from '@/lib/console-api.server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { ExchangeSelfSchema } from '@/lib/exchange-schemas';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink, ConsoleSection } from '@/components/console/ConsoleUi';
import { ConnectForm } from '@/components/console/exchange/ConnectForm';

export default async function ExchangeConnectPage() {
  await requireExchangeOperator();
  const t = await getTranslations('console.exchange');
  // Null (publishing not configured, or not readable) does not block Connect.
  const self = await consoleReadOptional('/v1/exchange/self', ExchangeSelfSchema);
  const blocked = self !== null && !self.published;
  return (
    <>
      <BackLink href={EXCHANGE_HREF}>{t('detail.back')}</BackLink>
      <Topbar title={t('list.connect')} subtitle={t('connect.subtitle')} />
      {blocked ? (
        <ConsoleSection>
          <p role="note" className="text-[13.5px] text-ink-700">
            {t('self.connect_blocked')}
          </p>
        </ConsoleSection>
      ) : (
        <ConnectForm />
      )}
    </>
  );
}
