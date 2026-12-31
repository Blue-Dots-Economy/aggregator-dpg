/**
 * The VC config editor of the Verification settings (network admin).
 *
 * `?type=` is the profile type and `?item=` the schema version. `?config=`
 * names the config to edit and `?copy=` the config a new one starts from;
 * without either the page creates a new config. An unknown or invalid value
 * answers "not found". When the profile types or the config cannot be read,
 * the page shows a "not available right now" notice.
 */

import { getTranslations } from 'next-intl/server';
import { BackLink, ConsoleSection } from '@/components/console/ConsoleUi';
import { VcConfigEditor } from '@/components/console/settings/VcConfigEditor';
import { Topbar } from '@/components/shell/Topbar';
import { vcTabHref } from '@/lib/verification-configs';
import { loadVcConfigEditor } from '@/lib/verification-configs.server';

export default async function ConsoleVcConfigEditPage({
  searchParams,
}: Readonly<{ searchParams: Promise<Record<string, string | string[] | undefined>> }>) {
  const [t, data] = await Promise.all([
    getTranslations('console'),
    loadVcConfigEditor(await searchParams),
  ]);
  if (!data) {
    return (
      <>
        <Topbar title={t('settings.vc_config.editor.title_create')} />
        <ConsoleSection>
          <p className="py-4 text-[13.5px] text-ink-700">{t('settings.vc_config.unavailable')}</p>
        </ConsoleSection>
      </>
    );
  }
  const { profileType, itemType, mode, source, providers } = data;
  return (
    <>
      <BackLink href={vcTabHref(profileType.domain, itemType.itemType)}>
        {t('settings.vc_config.editor.back')}
      </BackLink>
      <Topbar
        title={t(`settings.vc_config.editor.title_${mode}`)}
        subtitle={t('settings.vc_config.editor.subtitle', {
          profileType: profileType.label,
          schemaVersion: itemType.title ?? itemType.itemType,
        })}
      />
      <VcConfigEditor
        profileType={{ id: profileType.domain, label: profileType.label }}
        itemType={itemType}
        mode={mode}
        source={source}
        providers={providers}
      />
    </>
  );
}
