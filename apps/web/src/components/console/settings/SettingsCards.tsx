/**
 * The cards of a read-only Settings page: a note that the values are set at
 * deployment, then one titled card of label / value pairs per group.
 */

import { getTranslations } from 'next-intl/server';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import type { SettingValue, SettingsCard } from '@/lib/instance-settings-cards';

type Translate = Awaited<ReturnType<typeof getTranslations<'console'>>>;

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
 * @param props.cards - The cards, in display order.
 */
export async function SettingsCards({ cards }: Readonly<{ cards: readonly SettingsCard[] }>) {
  const t = await getTranslations('console');
  return (
    <div className="flex flex-col gap-4">
      <p className="flex flex-wrap items-center gap-2 text-[13px] text-ink-500">
        <span className="rounded-full bg-ink-50 px-2.5 py-1 text-[12px] font-bold text-ink-700">
          {t('settings.read_only')}
        </span>
        {t('settings.read_only_note')}
      </p>
      {cards.map((c) => (
        <ConsoleSection
          key={`${c.card}:${c.name ?? ''}`}
          title={
            c.name
              ? t(`settings.cards.${c.card}`, { name: c.name })
              : t(`settings.cards.${c.card}`, { name: '' })
          }
        >
          <DetailList
            items={c.rows.map((r) => ({
              label: t(`settings.fields.${r.field}`),
              value: valueText(r.value, t),
            }))}
          />
        </ConsoleSection>
      ))}
    </div>
  );
}
