/**
 * The tab bar of a Settings page. Each tab is a link that sets `?tab=`, so the
 * open tab is in the URL and the page renders on the server.
 */

import Link from 'next/link';
import { cn } from '@/lib/cn';
import { I, type IconName } from '@/icons';

/** One tab: its `?tab=` value, its title and its icon. */
export interface SettingsTab {
  key: string;
  title: string;
  icon: IconName;
}

/**
 * Renders the tabs as links. The bar scrolls sideways when it is wider than the page.
 *
 * @param props.label - Accessible name of the bar.
 * @param props.path - The page's path, without a query.
 * @param props.tabs - The tabs, in display order.
 * @param props.active - The `key` of the open tab.
 */
export function SettingsTabs({
  label,
  path,
  tabs,
  active,
}: Readonly<{ label: string; path: string; tabs: readonly SettingsTab[]; active: string }>) {
  return (
    <nav
      aria-label={label}
      className="flex max-w-full gap-1 overflow-x-auto rounded-[12px] border border-(--bd-border) bg-(--bd-bg) p-1 sm:w-fit"
    >
      {tabs.map((tab) => {
        const Icon = I[tab.icon];
        return (
          <Link
            key={tab.key}
            href={`${path}?tab=${tab.key}`}
            aria-current={active === tab.key ? 'page' : undefined}
            className={cn(
              'flex min-h-11 shrink-0 items-center justify-center gap-2 whitespace-nowrap rounded-[9px] px-4 text-[13.5px] font-semibold',
              active === tab.key
                ? 'bg-(--bd-card) text-(--bd-primary-600) shadow-sm'
                : 'text-ink-500 hover:text-ink-900',
            )}
          >
            <Icon size={15} />
            {tab.title}
          </Link>
        );
      })}
    </nav>
  );
}
