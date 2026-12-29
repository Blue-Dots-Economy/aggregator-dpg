/**
 * The Verification settings placeholder: a tab per area, each marked
 * "Coming soon". The Attestation and VC tabs list the profile types they
 * will be defined for.
 */

import Link from 'next/link';
import { getTranslations } from 'next-intl/server';
import { ConsoleSection } from '../ConsoleUi';
import { cn } from '@/lib/cn';
import { I, type IconName } from '@/icons';

/** The tabs, in display order; the value is the `?tab=` query value. */
export const VERIFICATION_TABS = ['providers', 'attestation', 'vc'] as const;
export type VerificationTab = (typeof VERIFICATION_TABS)[number];

/** The icon on each tab and its placeholder. */
const TAB_ICON: Readonly<Record<VerificationTab, IconName>> = {
  providers: 'briefcase',
  attestation: 'check',
  vc: 'shield',
};

/** The icon of one tab. */
function TabIconOf({ tab }: Readonly<{ tab: VerificationTab }>) {
  const Icon = I[TAB_ICON[tab]];
  return <Icon size={15} />;
}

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
      <nav
        aria-label={t('settings.verification.tab_label')}
        className="flex w-full gap-1 rounded-[12px] border border-(--bd-border) bg-(--bd-bg) p-1 sm:w-fit"
      >
        {VERIFICATION_TABS.map((v) => (
          <Link
            key={v}
            href={`/console/settings/verification?tab=${v}`}
            aria-current={tab === v ? 'page' : undefined}
            className={cn(
              'flex min-h-11 flex-1 items-center justify-center gap-2 rounded-[9px] px-4 text-[13.5px] font-semibold sm:flex-none',
              tab === v
                ? 'bg-(--bd-card) text-(--bd-primary-600) shadow-sm'
                : 'text-ink-500 hover:text-ink-900',
            )}
          >
            <TabIconOf tab={v} />
            {t(`settings.verification.tabs.${v}.title`)}
          </Link>
        ))}
      </nav>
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
