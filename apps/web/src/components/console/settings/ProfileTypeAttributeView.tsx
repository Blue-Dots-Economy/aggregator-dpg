/**
 * The attribute view of a chosen profile type, with a selector when the
 * profile type has more than one item type, and a notice when there is
 * nothing to show.
 */

import { getTranslations } from 'next-intl/server';
import { EmptyState } from '../ConsoleUi';
import {
  ProfileTypeAttributes,
  type AttributeColumn,
  type ExtraAttributeColumn,
} from './ProfileTypeAttributes';
import { SettingsTabs } from './SettingsTabs';
import {
  onlyAttributes,
  pick,
  type ProfileAttribute,
  type ProfileType,
} from '@/lib/profile-type-attributes';

/** Query parameter that names the item type. */
export const ITEM_TYPE_PARAM = 'item';

/**
 * Renders one profile type's attributes.
 *
 * @param props.profileType - The chosen profile type; undefined when the read failed or gave none.
 * @param props.item - The `?item=` value; an unknown value opens the default item type.
 * @param props.path - The page's path, for the item type links.
 * @param props.keep - Query values the item type links keep.
 * @param props.columns - The base columns to show. Defaults to all.
 * @param props.extraColumns - Columns added after the base columns.
 * @param props.only - Keeps only the attributes it accepts; a section left empty is dropped.
 * @param props.showSummary - Shows the schema title and attribute counts. Defaults to true.
 * @param props.showItemTypes - Shows the item type selector when there is more than one. Defaults to true; false for a page that renders its own.
 */
export async function ProfileTypeAttributeView({
  profileType,
  item,
  path,
  keep,
  columns,
  extraColumns,
  only,
  showSummary,
  showItemTypes = true,
}: Readonly<{
  profileType: ProfileType | undefined;
  item: string | undefined;
  path: string;
  keep: Readonly<Record<string, string>>;
  columns?: readonly AttributeColumn[];
  extraColumns?: readonly ExtraAttributeColumn[];
  only?: (attribute: ProfileAttribute) => boolean;
  showSummary?: boolean;
  showItemTypes?: boolean;
}>) {
  const t = await getTranslations('console');
  const itemType = profileType ? pick(profileType.itemTypes, (i) => i.itemType, item) : undefined;
  if (!profileType || !itemType) {
    return <EmptyState>{t('settings.attributes.unavailable')}</EmptyState>;
  }
  return (
    <div className="flex flex-col gap-4">
      {showItemTypes && profileType.itemTypes.length > 1 ? (
        <SettingsTabs
          label={t('settings.attributes.item_type_label')}
          path={path}
          param={ITEM_TYPE_PARAM}
          keep={keep}
          active={itemType.itemType}
          tabs={profileType.itemTypes.map((i) => ({
            key: i.itemType,
            title: i.title ?? i.itemType,
            icon: 'copy',
          }))}
        />
      ) : null}
      <ProfileTypeAttributes
        itemType={only ? onlyAttributes(itemType, only) : itemType}
        {...(showSummary === undefined ? {} : { showSummary })}
        {...(columns ? { columns } : {})}
        {...(extraColumns ? { extraColumns } : {})}
      />
    </div>
  );
}
