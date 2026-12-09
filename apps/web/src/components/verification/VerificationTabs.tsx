'use client';

/** The All / Needs Review / Verified tabs over the participant table, with their counts. */

import { useTranslations } from 'next-intl';
import { SegmentedTabs } from '../ui/SegmentedTabs';
import type { VerificationCounts } from '../../lib/row-verification';
import type { VerificationTab } from '../../services/dashboard.service';

export function VerificationTabs({
  value,
  counts,
  onChange,
}: Readonly<{
  value: VerificationTab;
  counts: VerificationCounts;
  onChange: (tab: VerificationTab) => void;
}>) {
  const t = useTranslations('dashboard.verify');
  return (
    <SegmentedTabs
      value={value}
      onChange={onChange}
      className="max-w-full overflow-x-auto"
      items={[
        { id: 'all', label: t('tab_all') },
        { id: 'needs_review', label: t('tab_needs_review', { count: counts.needs_review }) },
        { id: 'verified', label: t('tab_verified', { count: counts.verified }) },
      ]}
    />
  );
}
