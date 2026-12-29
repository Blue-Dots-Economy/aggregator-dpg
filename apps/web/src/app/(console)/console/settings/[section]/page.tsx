/**
 * One read-only Settings page of the console, for the network admin.
 *
 * The path segment picks the page; an unknown one is "not found".
 */

import { notFound } from 'next/navigation';
import { getTranslations } from 'next-intl/server';
import { Topbar } from '@/components/shell/Topbar';
import { SettingsCards } from '@/components/console/settings/SettingsCards';
import { getEnabledLocales } from '@/i18n/config';
import { settingsCards } from '@/lib/instance-settings-cards';
import { SETTINGS_SECTIONS, readSettingsData } from '@/lib/instance-settings.server';

export default async function ConsoleSettingsSectionPage({
  params,
}: Readonly<{ params: Promise<{ section: string }> }>) {
  const { section: raw } = await params;
  const section = SETTINGS_SECTIONS.find((s) => s === raw);
  if (!section) notFound();
  const [t, data] = await Promise.all([getTranslations('console'), readSettingsData()]);
  return (
    <>
      <Topbar
        title={t(`settings.pages.${section}.title`)}
        subtitle={t(`settings.pages.${section}.subtitle`)}
      />
      <SettingsCards cards={settingsCards(section, data, getEnabledLocales())} />
    </>
  );
}
