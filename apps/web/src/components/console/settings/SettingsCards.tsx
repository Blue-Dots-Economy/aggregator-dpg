/**
 * The cards of a read-only Settings page: a note that the values are set at
 * deployment, then one titled card of label / value pairs per group.
 */

import { Fragment, type ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import { I, type IconName } from '@/icons';
import type { SettingValue, SettingsCard } from '@/lib/instance-settings-cards';

type Translate = Awaited<ReturnType<typeof getTranslations<'console'>>>;

/** The icon beside each card's title, by card key. */
const CARD_ICON: Readonly<Record<string, IconName>> = {
  identity: 'globe',
  brand: 'spark',
  languages: 'message',
  profile_type: 'users',
  dashboard_buckets: 'trending',
  bulk_upload: 'upload',
  registration_mode: 'link',
  public_registration: 'qr',
  invites: 'send',
  phone_numbers: 'phone',
  hierarchy: 'briefcase',
  roles: 'user',
  access_control: 'shield',
  network_admins: 'lock',
  support: 'mail',
  campaign: 'bell',
  signals: 'link',
  storage: 'download',
};

/** Words kept in lower case inside a title. */
const SMALL_WORDS: ReadonlySet<string> = new Set(['a', 'and', 'for', 'of', 'or', 'the', 'to']);

/**
 * Writes a configuration key as a title: `voice_or_form` becomes "Voice or Form".
 * A name that already has a capital letter is a label and is kept as it is.
 */
function titleOf(name: string): string {
  if (/[A-Z]/.test(name)) return name;
  return name
    .split(/[_\s-]+/)
    .map((word, i) =>
      i > 0 && SMALL_WORDS.has(word) ? word : word.charAt(0).toUpperCase() + word.slice(1),
    )
    .join(' ');
}

/** Text for one value: yes / no, a joined list, or a dash when not set. */
function valueText(value: SettingValue, t: Translate): string {
  if (typeof value === 'boolean') return t(value ? 'settings.yes' : 'settings.no');
  if (typeof value === 'number') return String(value);
  if (typeof value === 'string') return value || t('settings.not_set');
  if (value === null || value === undefined || value.length === 0) return t('settings.not_set');
  return value.join(', ');
}

/**
 * Renders the cards of one Settings page.
 *
 * @param props.intro - One line saying what the cards cover.
 * @param props.cards - The cards, in display order.
 * @param props.incomplete - True when a configuration read failed or no card has a value.
 * @param props.after - Content placed after the last card with the given key; at the end when there is none.
 */
export async function SettingsCards({
  intro,
  cards,
  incomplete,
  after,
}: Readonly<{
  intro: string;
  cards: readonly SettingsCard[];
  incomplete: boolean;
  after?: Readonly<{ card: string; content: ReactNode }> | undefined;
}>) {
  const t = await getTranslations('console');
  const afterIndex = after ? cards.map((c) => c.card).lastIndexOf(after.card) : -1;
  return (
    <div className="flex flex-col gap-4">
      <p className="text-[14px] text-ink-700">{intro}</p>
      <p className="flex flex-wrap items-center gap-2 text-[13px] text-ink-500">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-ink-50 px-2.5 py-1 text-[12px] font-bold text-ink-700">
          <I.lock size={12} />
          {t('settings.read_only')}
        </span>
        {t('settings.read_only_note')}
      </p>
      {incomplete ? (
        <p
          role="status"
          className="rounded-[12px] border border-amber-200 bg-amber-50 px-4 py-3 text-[13.5px] text-amber-900"
        >
          {t(cards.length === 0 ? 'settings.unavailable' : 'settings.partly_unavailable')}
        </p>
      ) : null}
      {cards.map((c, index) => {
        const Icon = I[CARD_ICON[c.card] ?? 'globe'];
        return (
          <Fragment key={`${c.card}:${c.name ?? ''}`}>
            <ConsoleSection
              title={
                <span className="inline-flex items-center gap-2">
                  <span className="text-(--bd-primary-600)">
                    <Icon size={16} />
                  </span>
                  {t(`settings.cards.${c.card}`, { name: titleOf(c.name ?? '') })}
                </span>
              }
            >
              <DetailList
                items={c.rows.map((r) => ({
                  label: t(`settings.fields.${r.field}`),
                  value: valueText(r.value, t),
                }))}
              />
            </ConsoleSection>
            {index === afterIndex ? after?.content : null}
          </Fragment>
        );
      })}
      {after && afterIndex < 0 ? after.content : null}
    </div>
  );
}
