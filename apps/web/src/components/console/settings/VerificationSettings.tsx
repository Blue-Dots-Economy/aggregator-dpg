/**
 * The Verification settings: a tab per area.
 *
 * Verification Config shows, for the chosen profile type, the settings from
 * the instance config file: whether verification is on, and which attributes
 * of the profile type it uses and requires. Read-only.
 * VC Config shows the saved VC config of the chosen profile type
 * (`VcConfigTab`), which the network admin creates, edits and retires.
 * Credential Providers is a "Coming Soon" placeholder.
 */

import { getTranslations } from 'next-intl/server';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import { ProfileTypeAttributeView } from './ProfileTypeAttributeView';
import type { AttributeColumn, ExtraAttributeColumn } from './ProfileTypeAttributes';
import { SettingsTabs } from './SettingsTabs';
import { SettingsTag as Tag } from './SettingsTag';
import { VcConfigTab } from './VcConfigTab';
import {
  PROFILE_TYPE_PARAM,
  configCoverage,
  configRole,
  pick,
  type AttributeConfig,
  type ProfileType,
} from '@/lib/profile-type-attributes';
import { VC_SETTINGS_PATH } from '@/lib/verification-configs';
import type { VcTabConfigs } from '@/lib/verification-configs.server';
import { I, type IconName } from '@/icons';

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** Path of the Verification settings page. */
const VERIFICATION_PATH = VC_SETTINGS_PATH;

/** The tabs, in display order; the value is the `?tab=` query value. */
export const VERIFICATION_TABS = ['providers', 'verification', 'vc'] as const;
export type VerificationTab = (typeof VERIFICATION_TABS)[number];

/** The tab that shows the config file's settings per profile type. */
type ConfigTab = 'verification';

/** The icon on each tab. */
const TAB_ICON: Readonly<Record<VerificationTab, IconName>> = {
  providers: 'briefcase',
  verification: 'check',
  vc: 'shield',
};

/** The schema columns the config tabs show beside their own two. */
const CONFIG_COLUMNS: readonly AttributeColumn[] = ['attribute', 'key', 'type', 'private'];

/** Width in rem of the "in config" and "required" columns. */
const CONFIG_COLUMN_REM = 13;

const DASH = '—';

/** The status tag of a config: on or off. */
function Status({ config, t }: Readonly<{ config: AttributeConfig; t: Translate }>) {
  return config.enabled ? (
    <Tag tone="green">
      <I.check size={11} />
      {t('settings.verification.status.on')}
    </Tag>
  ) : (
    <Tag tone="amber">{t('settings.verification.status.off')}</Tag>
  );
}

/** The column a config tab adds: whether the attribute is required or optional in the config. */
function configColumns(
  tab: ConfigTab,
  config: AttributeConfig,
  t: Translate,
): ExtraAttributeColumn[] {
  return [
    {
      key: 'required',
      header: t(`settings.verification.columns.${tab}.required`),
      widthRem: CONFIG_COLUMN_REM,
      cell: (attribute) =>
        configRole(config, attribute.key) === 'required' ? (
          <Tag tone="blue">
            <I.check size={11} />
            {t('settings.verification.required')}
          </Tag>
        ) : (
          <Tag tone="grey">{t('settings.verification.optional')}</Tag>
        ),
    },
  ];
}

/** The card shown when the config file holds no attributes for the profile type. */
function NoConfig({
  tab,
  profileType,
  t,
}: Readonly<{ tab: ConfigTab; profileType: ProfileType; t: Translate }>) {
  const Icon = I[TAB_ICON[tab]];
  return (
    <ConsoleSection>
      <div className="flex flex-col items-center gap-2 py-10 text-center">
        <span className="flex h-11 w-11 items-center justify-center rounded-full bg-ink-50 text-ink-500">
          <Icon size={20} />
        </span>
        <h2 className="font-display text-[17px] font-bold text-ink-900">
          {t(`settings.verification.no_config.${tab}`, { profileType: profileType.label })}
        </h2>
        <p className="max-w-[34rem] text-[13.5px] text-ink-500">
          {t(`settings.verification.no_config.${tab}_body`)}
        </p>
      </div>
    </ConsoleSection>
  );
}

/**
 * The config of one profile type: a summary card, then the attributes in the
 * config. A profile type the config file does not cover shows "No config".
 */
async function ProfileTypeConfig({
  tab,
  profileType,
  item,
}: Readonly<{ tab: ConfigTab; profileType: ProfileType; item: string | undefined }>) {
  const t = await getTranslations('console');
  const config = profileType.verification;
  const itemType = pick(profileType.itemTypes, (i) => i.itemType, item);
  const coverage = itemType ? configCoverage(config, itemType) : undefined;
  const Icon = I[TAB_ICON[tab]];
  const text = (value: string | null) => value ?? DASH;
  if (!config.configured || !coverage) {
    return <NoConfig tab={tab} profileType={profileType} t={t} />;
  }
  return (
    <>
      <ConsoleSection
        title={
          <span className="inline-flex items-center gap-2">
            <span className="text-(--bd-primary-600)">
              <Icon size={16} />
            </span>
            {t('settings.verification.for_profile_type', {
              tab: t(`settings.verification.tabs.${tab}.title`),
              profileType: profileType.label,
            })}
          </span>
        }
        action={<Status config={config} t={t} />}
      >
        <div className="flex flex-col gap-4">
          <DetailList
            items={[
              { label: t('settings.verification.fields.level'), value: text(config.level) },
              {
                label: t('settings.verification.fields.bulk_upload_confirmation'),
                value: text(config.bulkUploadConfirmation),
              },
              {
                label: t('settings.verification.fields.attributes'),
                value: t('settings.verification.of_total', {
                  count: coverage.included,
                  total: coverage.total,
                }),
              },
              {
                label: t('settings.verification.fields.required'),
                value: t('settings.verification.of_included', {
                  count: coverage.required,
                  total: coverage.included,
                }),
              },
            ]}
          />
          {coverage.unknown.length > 0 ? (
            <output className="block rounded-[12px] border border-amber-200 bg-amber-50 px-4 py-3 text-[13.5px] text-amber-900">
              {t('settings.verification.unknown_attributes', {
                keys: coverage.unknown.join(', '),
              })}
            </output>
          ) : null}
          <p className="text-[13px] text-ink-500">{t('settings.verification.note_source')}</p>
        </div>
      </ConsoleSection>
      {coverage.included > 0 ? (
        <ProfileTypeAttributeView
          profileType={profileType}
          item={item}
          path={VERIFICATION_PATH}
          keep={{ tab, type: profileType.domain }}
          columns={CONFIG_COLUMNS}
          only={(attribute) => configRole(config, attribute.key) !== 'none'}
          showSummary={false}
          extraColumns={configColumns(tab, config, t)}
        />
      ) : null}
      {coverage.included === 0 && coverage.unknown.length === 0 ? (
        <ConsoleSection>
          <p className="py-4 text-[13.5px] text-ink-700">
            {t('settings.verification.no_attributes')}
          </p>
        </ConsoleSection>
      ) : null}
    </>
  );
}

/** The "Coming Soon" card of a tab that has no content yet. */
function ComingSoon({ tab, t }: Readonly<{ tab: VerificationTab; t: Translate }>) {
  const Icon = I[TAB_ICON[tab]];
  return (
    <ConsoleSection>
      <div className="flex flex-col items-start gap-2 py-6">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-amber-50 px-2.5 py-1 text-[12px] font-bold text-amber-800">
          <I.calendar size={12} />
          {t('settings.coming_soon')}
        </span>
        <h2 className="inline-flex items-center gap-2 font-display text-[17px] font-bold text-ink-900">
          <span className="text-(--bd-primary-600)">
            <Icon size={17} />
          </span>
          {t(`settings.verification.tabs.${tab}.title`)}
        </h2>
        <p className="text-[13.5px] text-ink-500">{t(`settings.verification.tabs.${tab}.body`)}</p>
      </div>
    </ConsoleSection>
  );
}

/**
 * Renders the tab bar and the chosen tab.
 *
 * @param props.tab - The open tab.
 * @param props.profileTypes - The instance's profile types; null when the read failed.
 * @param props.type - The `?type=` value; an unknown value opens the first profile type.
 * @param props.item - The `?item=` value.
 * @param props.vcConfigs - The VC configs of the chosen profile type and schema version, for the VC Config tab; null or absent when not read.
 */
export async function VerificationSettings({
  tab,
  profileTypes,
  type,
  item,
  vcConfigs,
}: Readonly<{
  tab: VerificationTab;
  profileTypes: readonly ProfileType[] | null;
  type: string | undefined;
  item: string | undefined;
  vcConfigs?: VcTabConfigs | null;
}>) {
  const t = await getTranslations('console');
  const profileType = pick(profileTypes ?? [], (p) => p.domain, type);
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
      {tab === 'providers' ? (
        <ComingSoon tab={tab} t={t} />
      ) : (
        <>
          {profileTypes && profileTypes.length > 1 && profileType ? (
            <SettingsTabs
              label={t('settings.attributes.profile_type_label')}
              path={VERIFICATION_PATH}
              param={PROFILE_TYPE_PARAM}
              keep={{ tab }}
              active={profileType.domain}
              tabs={profileTypes.map((p) => ({ key: p.domain, title: p.label, icon: 'users' }))}
            />
          ) : null}
          <p className="flex flex-wrap items-center gap-3 text-[13.5px] text-ink-700">
            {tab === 'verification' ? (
              <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 text-[12px] font-bold text-ink-700">
                <I.lock size={12} />
                {t('settings.read_only')}
              </span>
            ) : null}
            {t(`settings.verification.tabs.${tab}.body`)}
          </p>
          {profileType && tab === 'verification' ? (
            <ProfileTypeConfig tab={tab} profileType={profileType} item={item} />
          ) : profileType ? (
            <VcConfigTab profileType={profileType} item={item} configs={vcConfigs ?? null} />
          ) : (
            <ConsoleSection>
              <p className="py-4 text-[13.5px] text-ink-700">
                {t('settings.attributes.unavailable')}
              </p>
            </ConsoleSection>
          )}
        </>
      )}
    </div>
  );
}
