/**
 * The tab bar of a Settings page. Each tab is a link that sets a query value
 * (`?tab=` unless told otherwise), so the open tab is in the URL and the page
 * renders on the server.
 */

import Link from 'next/link';
import { cn } from '@/lib/cn';
import { I, type IconName } from '@/icons';

/** One tab: its `?tab=` value, its title and its icon. */
export interface SettingsTab {
  key: string;
  title: string;
  icon: IconName;
  /** The tab's link. Defaults to the page's path with the tab's query value. */
  href?: string;
}

/**
 * Renders the tabs as links. The bar scrolls sideways when it is wider than the page.
 *
 * @param props.label - Accessible name of the bar.
 * @param props.path - The page's path, without a query.
 * @param props.tabs - The tabs, in display order.
 * @param props.active - The `key` of the open tab.
 * @param props.param - The query parameter the tabs set. Defaults to `tab`.
 * @param props.keep - Other query values every tab link keeps.
 */
export function SettingsTabs({
  label,
  path,
  tabs,
  active,
  param = 'tab',
  keep,
}: Readonly<{
  label: string;
  path: string;
  tabs: readonly SettingsTab[];
  active: string;
  param?: string;
  keep?: Readonly<Record<string, string>>;
}>) {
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
            href={
              tab.href ?? `${path}?${new URLSearchParams({ ...keep, [param]: tab.key }).toString()}`
            }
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
