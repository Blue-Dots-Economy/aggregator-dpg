/**
 * Verification settings: three tabs, each a "Coming soon" placeholder. The
 * Attestation and VC tabs also list the attributes of the chosen profile type.
 *
 * `?tab=` picks the tab and `?type=` the profile type; an unknown value opens the first.
 */

import { getTranslations } from 'next-intl/server';
import { Topbar } from '@/components/shell/Topbar';
import {
  VERIFICATION_TABS,
  VerificationComingSoon,
} from '@/components/console/settings/VerificationComingSoon';
import { readProfileTypes } from '@/lib/profile-type-attributes.server';

export default async function ConsoleVerificationSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ tab?: string; type?: string; item?: string }> }>) {
  const [t, params, profileTypes] = await Promise.all([
    getTranslations('console'),
    searchParams,
    readProfileTypes(),
  ]);
  const tab = VERIFICATION_TABS.find((v) => v === params.tab) ?? VERIFICATION_TABS[0];
  return (
    <>
      <Topbar
        title={t('settings.pages.verification.title')}
        subtitle={t('settings.pages.verification.subtitle')}
      />
      <VerificationComingSoon
        tab={tab}
        profileTypes={profileTypes}
        type={params.type}
        item={params.item}
      />
    </>
  );
}
