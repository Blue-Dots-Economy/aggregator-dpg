/**
 * Connect: ask another exchange for its packs. Needs capability
 * `exchange.operate` and the Exchange feature.
 */

import { getTranslations } from 'next-intl/server';
import { requireExchangeOperator } from '@/lib/exchange-access.server';
import { EXCHANGE_HREF } from '@/lib/exchange-client';
import { Topbar } from '@/components/shell/Topbar';
import { BackLink } from '@/components/console/ConsoleUi';
import { ConnectForm } from '@/components/console/exchange/ConnectForm';

export default async function ExchangeConnectPage() {
  await requireExchangeOperator();
  const t = await getTranslations('console.exchange');
  return (
    <>
      <BackLink href={EXCHANGE_HREF}>{t('detail.back')}</BackLink>
      <Topbar title={t('list.connect')} subtitle={t('connect.subtitle')} />
      <ConnectForm />
    </>
  );
}
