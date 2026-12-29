/**
 * Verification settings: three tabs, each a "Coming soon" placeholder.
 *
 * `?tab=` picks the tab; an unknown value opens the first.
 */

import { getTranslations } from 'next-intl/server';
import { Topbar } from '@/components/shell/Topbar';
import {
  VERIFICATION_TABS,
  VerificationComingSoon,
} from '@/components/console/settings/VerificationComingSoon';
import { networkDomains } from '@/lib/console-domains.server';
import { requireNetworkAdminPage } from '@/lib/instance-settings.server';

export default async function ConsoleVerificationSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ tab?: string }> }>) {
  await requireNetworkAdminPage();
  const [t, params, domains] = await Promise.all([
    getTranslations('console'),
    searchParams,
    networkDomains(),
  ]);
  const tab = VERIFICATION_TABS.find((v) => v === params.tab) ?? VERIFICATION_TABS[0];
  return (
    <>
      <Topbar
        title={t('settings.pages.verification.title')}
        subtitle={t('settings.pages.verification.subtitle')}
      />
      <VerificationComingSoon tab={tab} profileTypes={domains.map((d) => d.label)} />
    </>
  );
}
