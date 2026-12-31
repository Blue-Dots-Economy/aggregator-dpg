/**
 * Verification settings: the instance's credential providers and what each
 * is enabled for, read-only, the Verification config of each profile type, read-only, and the VC config
 * of each profile type, which the network admin manages.
 *
 * `?tab=` picks the tab, `?type=` the profile type and `?item=` the schema
 * version; an unknown value opens the first.
 */

import { getTranslations } from 'next-intl/server';
import { Topbar } from '@/components/shell/Topbar';
import {
  VERIFICATION_TABS,
  VerificationSettings,
} from '@/components/console/settings/VerificationSettings';
import { pick } from '@/lib/profile-type-attributes';
import { readProfileTypes } from '@/lib/profile-type-attributes.server';
import { readProviderUses, readVcTabConfigs } from '@/lib/verification-configs.server';

export default async function ConsoleVerificationSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ tab?: string; type?: string; item?: string }> }>) {
  const [t, params, profileTypes] = await Promise.all([
    getTranslations('console'),
    searchParams,
    readProfileTypes(),
  ]);
  const tab = VERIFICATION_TABS.find((v) => v === params.tab) ?? VERIFICATION_TABS[0];
  const profileType = pick(profileTypes ?? [], (p) => p.domain, params.type);
  const itemType = pick(profileType?.itemTypes ?? [], (i) => i.itemType, params.item);
  const providers = tab === 'providers' ? await readProviderUses() : null;
  const vcConfigs =
    tab === 'vc' && profileType && itemType
      ? await readVcTabConfigs({
          profileType: profileType.domain,
          schemaVersion: itemType.itemType,
        })
      : null;
  return (
    <>
      <Topbar
        title={t('settings.pages.verification.title')}
        subtitle={t('settings.pages.verification.subtitle')}
      />
      <VerificationSettings
        tab={tab}
        profileTypes={profileTypes}
        type={params.type}
        item={params.item}
        providers={providers}
        vcConfigs={vcConfigs}
      />
    </>
  );
}
