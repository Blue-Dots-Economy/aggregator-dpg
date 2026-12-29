/**
 * The Verification settings placeholder: a tab per area, each marked
 * "Coming soon". The Attestation and VC tabs list the profile types they
 * will be defined for.
 */

import { getTranslations } from 'next-intl/server';
import { ConsoleSection } from '../ConsoleUi';
import { SettingsTabs } from './SettingsTabs';
import { I, type IconName } from '@/icons';

/** Path of the Verification settings page. */
const VERIFICATION_PATH = '/console/settings/verification';

/** The tabs, in display order; the value is the `?tab=` query value. */
export const VERIFICATION_TABS = ['providers', 'attestation', 'vc'] as const;
export type VerificationTab = (typeof VERIFICATION_TABS)[number];

/** The icon on each tab and its placeholder. */
const TAB_ICON: Readonly<Record<VerificationTab, IconName>> = {
  providers: 'briefcase',
  attestation: 'check',
  vc: 'shield',
};

/** Tabs whose content is defined per profile type. */
const PER_PROFILE_TYPE: readonly VerificationTab[] = ['attestation', 'vc'];

/**
 * Renders the tab bar and the chosen tab's placeholder.
 *
 * @param props.tab - The open tab.
 * @param props.profileTypes - Labels of the network's profile types.
 */
export async function VerificationComingSoon({
  tab,
  profileTypes,
}: Readonly<{ tab: VerificationTab; profileTypes: readonly string[] }>) {
  const t = await getTranslations('console');
  const TabIcon = I[TAB_ICON[tab]];
  const blocks = PER_PROFILE_TYPE.includes(tab) && profileTypes.length > 0 ? profileTypes : [null];
  return (
    <div className="flex flex-col gap-4">
      <SettingsTabs
        label={t('settings.verification.tab_label')}
        path={VERIFICATION_PATH}
        active={tab}
        tabs={VERIFICATION_TABS.map((v) => ({
          key: v,
          title: t(`settings.verification.tabs.${v}.title`),
          icon: TAB_ICON[v],
        }))}
      />
      {blocks.map((profileType) => (
        <ConsoleSection key={profileType ?? tab}>
          <div className="flex flex-col items-start gap-2 py-6">
            <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[12px] font-bold text-amber-800">
              <I.calendar size={12} />
              {t('settings.coming_soon')}
            </span>
            <h2 className="inline-flex items-center gap-2 font-display text-[17px] font-bold text-ink-900">
              <span className="text-(--bd-primary-600)">
                <TabIcon size={17} />
              </span>
              {profileType
                ? t('settings.verification.for_profile_type', {
                    tab: t(`settings.verification.tabs.${tab}.title`),
                    profileType,
                  })
                : t(`settings.verification.tabs.${tab}.title`)}
            </h2>
            <p className="text-[13.5px] text-ink-500">
              {t(`settings.verification.tabs.${tab}.body`)}
            </p>
          </div>
        </ConsoleSection>
      ))}
    </div>
  );
}
