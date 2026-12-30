/**
 * The attribute view of one profile type: a summary line, then a table per
 * form section with one row per attribute.
 *
 * The Profile Types settings tab shows every column. The Attestation and VC
 * settings show fewer and add their own through `extraColumns`.
 */

import type { ReactNode } from 'react';
import { getTranslations } from 'next-intl/server';
import { ConsoleSection, EmptyState } from '../ConsoleUi';
import { I } from '@/icons';
import {
  ALLOWED_VALUES_SHOWN,
  KNOWN_ATTRIBUTE_TYPES,
  attributeCounts,
  rulePhrases,
  type ProfileAttribute,
  type ProfileItemType,
} from '@/lib/profile-type-attributes';

type Translate = Awaited<ReturnType<typeof getTranslations>>;

/** The columns the view can show, in display order. */
export const ATTRIBUTE_COLUMNS = [
  'attribute',
  'key',
  'type',
  'required',
  'private',
  'rules',
  'values',
] as const;
export type AttributeColumn = (typeof ATTRIBUTE_COLUMNS)[number];

/** A column a page adds after the base columns. */
export interface ExtraAttributeColumn {
  key: string;
  header: string;
  /** Width in rem. Defaults to a width that fits a tag or a checkbox. */
  widthRem?: number;
  /** The cell of one attribute. A cell that takes input is a client component. */
  cell: (attribute: ProfileAttribute) => ReactNode;
}

/**
 * Width of each base column in rem. Every section's table uses the same
 * widths, so the columns line up down the page.
 */
const COLUMN_REM: Readonly<Record<AttributeColumn, number>> = {
  attribute: 14,
  key: 12,
  type: 7,
  required: 6.5,
  private: 6,
  rules: 9,
  values: 14,
};

/** Width in rem of a column a page adds, unless it sets its own. */
const EXTRA_COLUMN_REM = 9;

const DASH = '—';
const CELL = 'px-4 py-3 align-top text-[13.5px] text-ink-900';
const HEAD =
  'px-4 py-2.5 text-left text-[11.5px] font-bold uppercase tracking-wide text-ink-500 whitespace-nowrap';

/** A small coloured tag. */
function Tag({
  tone,
  children,
}: Readonly<{ tone: 'blue' | 'amber' | 'grey'; children: ReactNode }>) {
  const tones = {
    blue: 'bg-(--bd-primary-50) text-(--bd-primary-600)',
    amber: 'bg-amber-50 text-amber-800',
    grey: 'bg-ink-50 text-ink-700',
  } as const;
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-bold ${tones[tone]}`}
    >
      {children}
    </span>
  );
}

/** The type name, with "(List)" for an attribute that holds several values. */
function typeText(attribute: ProfileAttribute, t: Translate): string {
  const type = KNOWN_ATTRIBUTE_TYPES.includes(attribute.type) ? attribute.type : 'other';
  const name = t(`settings.attributes.types.${type}`);
  return attribute.list ? t('settings.attributes.list_of', { type: name }) : name;
}

/** The allowed values: the first few, then the rest behind a "+N more" toggle. */
function AllowedValues({ values, t }: Readonly<{ values: readonly string[]; t: Translate }>) {
  if (values.length === 0) return <>{DASH}</>;
  const shown = values.slice(0, ALLOWED_VALUES_SHOWN);
  const rest = values.slice(ALLOWED_VALUES_SHOWN);
  return (
    <div>
      <span>{shown.join(', ')}</span>
      {rest.length > 0 ? (
        <details className="mt-1">
          <summary className="cursor-pointer text-[12.5px] font-semibold text-(--bd-primary-600)">
            {t('settings.attributes.more_values', { count: rest.length })}
          </summary>
          <span className="text-ink-700">{rest.join(', ')}</span>
        </details>
      ) : null}
    </div>
  );
}

/** The rules in words, one per line. A pattern shows its expression on request. */
function Rules({ attribute, t }: Readonly<{ attribute: ProfileAttribute; t: Translate }>) {
  const phrases = rulePhrases(attribute.rules);
  if (phrases.length === 0) return <>{DASH}</>;
  return (
    <ul className="flex flex-col gap-0.5">
      {phrases.map((p) =>
        p.phrase === 'pattern' ? (
          <li key={p.phrase}>
            <details>
              <summary className="cursor-pointer">{t('settings.attributes.rules.pattern')}</summary>
              <code className="break-all text-[12px] text-ink-700">{p.values.value}</code>
            </details>
          </li>
        ) : (
          <li key={p.phrase}>{t(`settings.attributes.rules.${p.phrase}`, p.values)}</li>
        ),
      )}
    </ul>
  );
}

/** The cell of one base column. */
function BaseCell({
  column,
  attribute,
  t,
}: Readonly<{ column: AttributeColumn; attribute: ProfileAttribute; t: Translate }>) {
  switch (column) {
    case 'attribute':
      return (
        <div>
          <div className="flex flex-wrap items-center gap-2 font-semibold">
            {attribute.label}
            {attribute.conditional ? (
              <Tag tone="grey">{t('settings.attributes.conditional')}</Tag>
            ) : null}
          </div>
          {attribute.description ? (
            <p className="mt-0.5 text-[12.5px] text-ink-500">{attribute.description}</p>
          ) : null}
        </div>
      );
    case 'key':
      return <code className="break-all text-[12.5px] text-ink-700">{attribute.key}</code>;
    case 'type':
      return <span>{typeText(attribute, t)}</span>;
    case 'required':
      return attribute.required ? (
        <Tag tone="blue">
          <I.check size={11} />
          {t('settings.attributes.required')}
        </Tag>
      ) : (
        <>{DASH}</>
      );
    case 'private':
      return attribute.private ? (
        <Tag tone="amber">
          <I.lock size={11} />
          {t('settings.attributes.private')}
        </Tag>
      ) : (
        <>{DASH}</>
      );
    case 'rules':
      return <Rules attribute={attribute} t={t} />;
    case 'values':
      return <AllowedValues values={attribute.allowedValues} t={t} />;
  }
}

/**
 * Renders the attributes of one item type of a profile type.
 *
 * @param props.itemType - The item type to show.
 * @param props.columns - The base columns to show. Defaults to all.
 * @param props.extraColumns - Columns added after the base columns.
 * @param props.showSummary - Shows the schema title and attribute counts above the tables. Defaults to true.
 */
export async function ProfileTypeAttributes({
  itemType,
  showSummary = true,
  columns = ATTRIBUTE_COLUMNS,
  extraColumns = [],
}: Readonly<{
  itemType: ProfileItemType;
  showSummary?: boolean;
  columns?: readonly AttributeColumn[];
  extraColumns?: readonly ExtraAttributeColumn[];
}>) {
  const t = await getTranslations('console');
  const counts = attributeCounts(itemType);
  const widths = [
    ...columns.map((column) => ({ key: column, rem: COLUMN_REM[column] })),
    ...extraColumns.map((column) => ({
      key: `extra:${column.key}`,
      rem: column.widthRem ?? EXTRA_COLUMN_REM,
    })),
  ];
  const totalRem = widths.reduce((sum, width) => sum + width.rem, 0);
  if (counts.total === 0) return <EmptyState>{t('settings.attributes.none')}</EmptyState>;
  return (
    <div className="flex flex-col gap-4">
      {showSummary ? (
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[13.5px] text-ink-700">
          {itemType.title ? <strong className="text-ink-900">{itemType.title}</strong> : null}
          <code className="text-[12.5px]">{itemType.itemType}</code>
          <span>{t('settings.attributes.count_total', { count: counts.total })}</span>
          <span>{t('settings.attributes.count_required', { count: counts.required })}</span>
          <span>{t('settings.attributes.count_private', { count: counts.private })}</span>
        </p>
      ) : null}
      {itemType.sections.map((section, index) => (
        <ConsoleSection
          // A schema may repeat a section title, so the position is part of the key.
          key={`${index}:${section.title ?? ''}`}
          flush
          title={
            <span className="inline-flex items-center gap-2">
              {section.title ?? t('settings.attributes.other_section')}
              <span className="text-[12.5px] font-semibold text-ink-500">
                {section.attributes.length}
              </span>
            </span>
          }
        >
          <div className="overflow-x-auto">
            <table
              className="w-full table-fixed border-collapse"
              style={{ minWidth: `${totalRem}rem` }}
            >
              <colgroup>
                {widths.map((width) => (
                  <col key={width.key} style={{ width: `${(width.rem / totalRem) * 100}%` }} />
                ))}
              </colgroup>
              <thead>
                <tr className="border-b border-(--bd-border-soft) bg-(--bd-bg)">
                  {columns.map((column) => (
                    <th key={column} scope="col" className={HEAD}>
                      {t(`settings.attributes.columns.${column}`)}
                    </th>
                  ))}
                  {extraColumns.map((column) => (
                    <th key={column.key} scope="col" className={HEAD}>
                      {column.header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {section.attributes.map((attribute) => (
                  <tr
                    key={attribute.key}
                    className="border-b border-(--bd-border-soft) last:border-b-0"
                  >
                    {columns.map((column) => (
                      <td key={column} className={CELL}>
                        <BaseCell column={column} attribute={attribute} t={t} />
                      </td>
                    ))}
                    {extraColumns.map((column) => (
                      <td key={column.key} className={CELL}>
                        {column.cell(attribute)}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ConsoleSection>
      ))}
    </div>
  );
}
