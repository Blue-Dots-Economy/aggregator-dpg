/**
 * The Credential Providers tab of the Verification settings.
 *
 * Shows the credential providers of the instance, one card each, and whether
 * each is enabled for verification and for VC. Read-only: the list comes from
 * the deployment's `CREDENTIAL_PROVIDERS` setting.
 */

import { getTranslations } from 'next-intl/server';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import { SettingsTag as Tag } from './SettingsTag';
import { PROVIDER_USES, type ProviderUses } from '@/lib/verification-configs';
import { I } from '@/icons';

/**
 * Renders the providers, a "none" card, or a notice when the list could not be read.
 *
 * @param props.providers - The providers and their uses; null when the read failed.
 */
export async function CredentialProvidersTab({
  providers,
}: Readonly<{ providers: readonly ProviderUses[] | null }>) {
  const t = await getTranslations('console');
  const intro = (
    <p className="flex flex-wrap items-center gap-3 text-[13.5px] text-ink-700">
      <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 text-[12px] font-bold text-ink-700">
        <I.lock size={12} />
        {t('settings.read_only')}
      </span>
      {t('settings.verification.tabs.providers.body')}
    </p>
  );
  if (providers === null) {
    return (
      <>
        {intro}
        <ConsoleSection>
          <p className="py-4 text-[13.5px] text-ink-700">
            {t('settings.verification.providers.unavailable')}
          </p>
        </ConsoleSection>
      </>
    );
  }
  if (providers.length === 0) {
    return (
      <>
        {intro}
        <ConsoleSection>
          <div className="flex flex-col items-start gap-2 py-6">
            <h2 className="inline-flex items-center gap-2 font-display text-[17px] font-bold text-ink-900">
              <span className="text-(--bd-primary-600)">
                <I.briefcase size={17} />
              </span>
              {t('settings.verification.providers.none_title')}
            </h2>
            <p className="text-[13.5px] text-ink-500">
              {t('settings.verification.providers.none_body')}
            </p>
          </div>
        </ConsoleSection>
      </>
    );
  }
  return (
    <>
      {intro}
      <p className="text-[13px] text-ink-500">
        {t('settings.verification.providers.count', { count: providers.length })}
      </p>
      <div className="grid gap-4 lg:grid-cols-2">
        {providers.map((provider) => (
          <ConsoleSection key={provider.key} title={provider.key}>
            <DetailList
              items={PROVIDER_USES.map((use) => ({
                label: t(`settings.verification.providers.uses.${use}`),
                value: provider[use] ? (
                  <Tag tone="green">
                    <I.check size={11} />
                    {t('settings.verification.providers.state.on')}
                  </Tag>
                ) : (
                  <Tag tone="grey">{t('settings.verification.providers.state.off')}</Tag>
                ),
              }))}
            />
          </ConsoleSection>
        ))}
      </div>
    </>
  );
}
