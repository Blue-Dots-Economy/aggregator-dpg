/**
 * The VC Config tab of the Verification settings, for one profile type: the
 * schema version selector when there is more than one version, the config in
 * use with its attributes, or a card to create one, then the retired configs.
 */

import Link from 'next/link';
import { getFormatter, getTranslations } from 'next-intl/server';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import { ITEM_TYPE_PARAM, ProfileTypeAttributeView } from './ProfileTypeAttributeView';
import type { AttributeColumn } from './ProfileTypeAttributes';
import { SettingsTabs } from './SettingsTabs';
import { SettingsTag } from './SettingsTag';
import { VcConfigRetire } from './VcConfigRetire';
import { buttonClass } from '@/components/ui/button-class';
import { I } from '@/icons';
import { pick, type ProfileType } from '@/lib/profile-type-attributes';
import {
  VC_CONFIG_TYPE,
  VC_SETTINGS_PATH,
  configAttributeRole,
  configCounts,
  vcEditorHref,
  vcTabHref,
  type VerificationConfig,
} from '@/lib/verification-configs';
import type { VcTabConfigs } from '@/lib/verification-configs.server';

type Translate = Awaited<ReturnType<typeof getTranslations>>;
type FormatDate = (iso: string | null) => string;

/** The schema columns the tab shows beside its own. */
const CONFIG_COLUMNS: readonly AttributeColumn[] = ['attribute', 'key', 'type', 'private'];

/** Width in rem of the "required" column. */
const CONFIG_COLUMN_REM = 13;

const DASH = '—';

/** The card shown while the profile type has no VC config. */
function NoConfig({
  profileType,
  createHref,
  copyLinks,
  t,
}: Readonly<{
  profileType: ProfileType;
  createHref: string;
  /** One link per config of another schema version that a new config can start from. */
  copyLinks: ReadonlyArray<{ id: string; href: string; schemaVersion: string }>;
  t: Translate;
}>) {
  return (
    <ConsoleSection>
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-ink-50 text-ink-500">
          <I.shield size={20} />
        </span>
        <h2 className="font-display text-[17px] font-bold text-ink-900">
          {t('settings.verification.no_config.vc', { profileType: profileType.label })}
        </h2>
        <p className="max-w-[34rem] text-[13.5px] text-ink-500">
          {t('settings.vc_config.no_config_body')}
        </p>
        <div className="mt-2 flex flex-wrap items-center justify-center gap-2">
          <Link href={createHref} className={buttonClass('primary')}>
            {t('settings.vc_config.create')}
          </Link>
          {copyLinks.map((link) => (
            <Link key={link.id} href={link.href} className={buttonClass('ghost')}>
              {t('settings.vc_config.copy_from', { schemaVersion: link.schemaVersion })}
            </Link>
          ))}
        </div>
      </div>
    </ConsoleSection>
  );
}

/** The retired configs of the scope. `copyHref` is absent while the scope has an active config. */
function RetiredConfigs({
  configs,
  copyHref,
  formatDate,
  t,
}: Readonly<{
  configs: readonly VerificationConfig[];
  copyHref: ((id: string) => string) | undefined;
  formatDate: FormatDate;
  t: Translate;
}>) {
  const title = t('settings.vc_config.retired.title');
  return (
    <ConsoleSection title={title} flush>
      <ul aria-label={title}>
        {configs.map((config) => (
          <li
            key={config.id}
            className="flex flex-wrap items-center justify-between gap-3 border-b border-(--bd-border-soft) px-5 py-3 last:border-b-0"
          >
            <div className="min-w-0">
              <p className="text-[13.5px] font-semibold text-ink-900 wrap-break-word">
                {config.name}
              </p>
              <p className="text-[12.5px] text-ink-500">
                {t('settings.vc_config.retired.retired_on', { date: formatDate(config.retiredAt) })}
              </p>
            </div>
            {copyHref ? (
              <Link
                href={copyHref(config.id)}
                aria-label={t('settings.vc_config.retired.copy_label', { name: config.name })}
                className={buttonClass('ghost')}
              >
                {t('settings.vc_config.retired.copy')}
              </Link>
            ) : null}
          </li>
        ))}
      </ul>
    </ConsoleSection>
  );
}

/**
 * Renders the VC config of one profile type and schema version.
 *
 * @param props.profileType - The chosen profile type.
 * @param props.item - The `?item=` value; an unknown value opens the default schema version.
 * @param props.configs - The configs of the shown scope; null when their read failed.
 */
export async function VcConfigTab({
  profileType,
  item,
  configs,
}: Readonly<{
  profileType: ProfileType;
  item: string | undefined;
  configs: VcTabConfigs | null;
}>) {
  const [t, format] = await Promise.all([getTranslations('console'), getFormatter()]);
  const itemType = pick(profileType.itemTypes, (i) => i.itemType, item);
  // Shown above every state of the tab, so a version without a config can be picked too.
  const versions =
    itemType && profileType.itemTypes.length > 1 ? (
      <SettingsTabs
        label={t('settings.attributes.item_type_label')}
        path={VC_SETTINGS_PATH}
        param={ITEM_TYPE_PARAM}
        active={itemType.itemType}
        tabs={profileType.itemTypes.map((i) => ({
          key: i.itemType,
          title: i.title ?? i.itemType,
          icon: 'copy',
          href: vcTabHref(profileType.domain, i.itemType),
        }))}
      />
    ) : null;
  if (!configs || !itemType) {
    return (
      <>
        {versions}
        <ConsoleSection>
          <p className="py-4 text-[13.5px] text-ink-700">{t('settings.vc_config.unavailable')}</p>
        </ConsoleSection>
      </>
    );
  }
  const formatDate: FormatDate = (iso) =>
    iso
      ? format.dateTime(new Date(iso), { day: 'numeric', month: 'short', year: 'numeric' })
      : DASH;
  const scope = { type: profileType.domain, item: itemType.itemType };
  const { active, retired } = configs;
  const counts = active ? configCounts(active, itemType) : undefined;
  return (
    <>
      {versions}
      {active && counts ? (
        <>
          <ConsoleSection
            title={
              <span className="inline-flex items-center gap-2">
                <span className="text-(--bd-primary-600)">
                  <I.shield size={16} />
                </span>
                {t('settings.verification.for_profile_type', {
                  tab: t('settings.verification.tabs.vc.title'),
                  profileType: profileType.label,
                })}
              </span>
            }
            action={
              <span className="flex flex-wrap items-center gap-2">
                <Link
                  href={vcEditorHref({ ...scope, config: active.id })}
                  className={buttonClass('soft')}
                >
                  {t('settings.vc_config.edit')}
                </Link>
                <VcConfigRetire
                  configId={active.id}
                  version={active.version}
                  profileTypeLabel={profileType.label}
                />
              </span>
            }
          >
            <div className="flex flex-col gap-4">
              <DetailList
                items={[
                  { label: t('settings.vc_config.fields.name'), value: active.name },
                  {
                    label: t('settings.vc_config.fields.description'),
                    value: active.description ?? DASH,
                  },
                  ...(active.credentialProvider
                    ? [
                        {
                          label: t('settings.vc_config.fields.provider'),
                          value: active.credentialProvider,
                        },
                      ]
                    : []),
                  ...(active.credentialTemplate
                    ? [
                        {
                          label: t('settings.vc_config.fields.template'),
                          value: active.credentialTemplate,
                        },
                      ]
                    : []),
                  {
                    label: t('settings.verification.fields.attributes'),
                    value: t('settings.verification.of_total', {
                      count: counts.included,
                      total: counts.total,
                    }),
                  },
                  {
                    label: t('settings.verification.fields.required'),
                    value: t('settings.verification.of_included', {
                      count: counts.required,
                      total: counts.included,
                    }),
                  },
                  {
                    label: t('settings.vc_config.fields.last_changed'),
                    value: formatDate(active.updatedAt),
                  },
                ]}
              />
              {active.unknownKeys.length > 0 ? (
                <output className="block rounded-[12px] border border-amber-200 bg-amber-50 px-4 py-3 text-[13.5px] text-amber-900">
                  {t('settings.verification.unknown_attributes', {
                    keys: active.unknownKeys.join(', '),
                  })}
                </output>
              ) : null}
            </div>
          </ConsoleSection>
          {counts.included > 0 ? (
            <ProfileTypeAttributeView
              profileType={profileType}
              item={item}
              path={VC_SETTINGS_PATH}
              keep={{ tab: VC_CONFIG_TYPE, type: profileType.domain }}
              columns={CONFIG_COLUMNS}
              showItemTypes={false}
              only={(attribute) => configAttributeRole(active, attribute.key) !== 'none'}
              showSummary={false}
              extraColumns={[
                {
                  key: 'required',
                  header: t('settings.verification.columns.vc.required'),
                  widthRem: CONFIG_COLUMN_REM,
                  cell: (attribute) =>
                    configAttributeRole(active, attribute.key) === 'required' ? (
                      <SettingsTag tone="blue">
                        <I.check size={11} />
                        {t('settings.verification.required')}
                      </SettingsTag>
                    ) : (
                      <SettingsTag tone="grey">{t('settings.verification.optional')}</SettingsTag>
                    ),
                },
              ]}
            />
          ) : null}
        </>
      ) : (
        <NoConfig
          profileType={profileType}
          createHref={vcEditorHref(scope)}
          copyLinks={configs.copySources.map((source) => ({
            id: source.id,
            href: vcEditorHref({ ...scope, copy: source.id }),
            schemaVersion:
              profileType.itemTypes.find((i) => i.itemType === source.schemaVersion)?.title ??
              source.schemaVersion,
          }))}
          t={t}
        />
      )}
      {retired.length > 0 ? (
        <RetiredConfigs
          configs={retired}
          copyHref={active ? undefined : (id) => vcEditorHref({ ...scope, copy: id })}
          formatDate={formatDate}
          t={t}
        />
      ) : null}
    </>
  );
}
