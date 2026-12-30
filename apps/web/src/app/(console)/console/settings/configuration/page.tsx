/**
 * Configuration settings: the instance configuration, read-only, for the
 * network admin. One tab per group.
 *
 * `?tab=` picks the tab; an unknown value opens the first.
 */

import { getTranslations } from 'next-intl/server';
import { Topbar } from '@/components/shell/Topbar';
import { SettingsCards } from '@/components/console/settings/SettingsCards';
import { ProfileTypeAttributeView } from '@/components/console/settings/ProfileTypeAttributeView';
import { SettingsTabs } from '@/components/console/settings/SettingsTabs';
import { getEnabledLocales } from '@/i18n/config';
import type { IconName } from '@/icons';
import { sectionIncomplete, settingsCards } from '@/lib/instance-settings-cards';
import { PROFILE_TYPE_PARAM, pick } from '@/lib/profile-type-attributes';
import { readProfileTypes } from '@/lib/profile-type-attributes.server';
import {
  SETTINGS_CONFIGURATION_PATH,
  SETTINGS_SECTIONS,
  readSettingsData,
  type SettingsSection,
} from '@/lib/instance-settings.server';

/** The icon on each tab. */
const TAB_ICON: Readonly<Record<SettingsSection, IconName>> = {
  instance: 'globe',
  'profile-types': 'users',
  onboarding: 'upload',
  organisations: 'briefcase',
  communication: 'mail',
  integrations: 'link',
};

export default async function ConsoleConfigurationSettingsPage({
  searchParams,
}: Readonly<{ searchParams: Promise<{ tab?: string; type?: string; item?: string }> }>) {
  const [t, params, data] = await Promise.all([
    getTranslations('console'),
    searchParams,
    readSettingsData(),
  ]);
  const section = SETTINGS_SECTIONS.find((s) => s === params.tab) ?? SETTINGS_SECTIONS[0];
  const allCards = settingsCards(section, data, getEnabledLocales());
  const onProfileTypes = section === 'profile-types';
  const profileTypes = onProfileTypes ? await readProfileTypes() : null;
  const profileType = pick(profileTypes ?? [], (p) => p.domain, params.type);
  // Only the chosen profile type's summary card is shown.
  const cards = profileType
    ? allCards.filter((c) => c.card !== 'profile_type' || c.id === profileType.domain)
    : allCards;
  const keep = { tab: section, ...(profileType ? { type: profileType.domain } : {}) };
  return (
    <>
      <Topbar
        title={t('settings.pages.configuration.title')}
        subtitle={t('settings.pages.configuration.subtitle')}
      />
      <div className="flex flex-col gap-4">
        <SettingsTabs
          label={t('settings.configuration_tab_label')}
          path={SETTINGS_CONFIGURATION_PATH}
          active={section}
          tabs={SETTINGS_SECTIONS.map((s) => ({
            key: s,
            title: t(`settings.pages.${s}.title`),
            icon: TAB_ICON[s],
          }))}
        />
        {profileTypes && profileTypes.length > 1 && profileType ? (
          <SettingsTabs
            label={t('settings.attributes.profile_type_label')}
            path={SETTINGS_CONFIGURATION_PATH}
            param={PROFILE_TYPE_PARAM}
            keep={{ tab: section }}
            active={profileType.domain}
            tabs={profileTypes.map((p) => ({ key: p.domain, title: p.label, icon: 'users' }))}
          />
        ) : null}
        <SettingsCards
          intro={t(`settings.pages.${section}.subtitle`)}
          cards={cards}
          incomplete={cards.length === 0 || sectionIncomplete(section, data)}
          after={
            onProfileTypes
              ? {
                  card: 'profile_type',
                  content: (
                    <ProfileTypeAttributeView
                      profileType={profileType}
                      item={params.item}
                      path={SETTINGS_CONFIGURATION_PATH}
                      keep={keep}
                    />
                  ),
                }
              : undefined
          }
        />
      </div>
    </>
  );
}
