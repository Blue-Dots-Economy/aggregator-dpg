'use client';

/**
 * The bar above the participant table that holds the Verify action.
 *
 * Verify runs only for exactly one Verify-able profile. Otherwise the button explains
 * why on hover and, since phones have no hover, on tap.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { ShieldCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import { verifyBlock, type RowVerification, type VerifyBlock } from '../../lib/row-verification';

const BLOCK_KEYS: Record<VerifyBlock, string> = {
  none_selected: 'block_none_selected',
  many_selected: 'block_many_selected',
  nothing_new: 'block_nothing_new',
  not_verifiable: 'block_not_verifiable',
};

export function VerifyBar({
  selected,
  onVerify,
}: Readonly<{
  /** Verification blocks of the selected rows. */
  selected: (RowVerification | undefined)[];
  /** Opens the verify popup for the one selected profile. */
  onVerify: () => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const block = verifyBlock(selected);
  const reason = block ? t(BLOCK_KEYS[block]) : null;
  const [shownReason, setShownReason] = useState<string | null>(null);

  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-(--bd-border) px-5 py-2.5">
      <Button
        kind="primary"
        icon={<ShieldCheck size={14} />}
        aria-disabled={block !== null}
        title={reason ?? undefined}
        onClick={() => (block ? setShownReason(reason) : onVerify())}
        className={`min-h-11 px-3 py-1.5 text-[12.5px] sm:min-h-0 ${block ? 'cursor-not-allowed opacity-50' : ''}`}
      >
        {t('verify')}
      </Button>
      <span aria-live="polite" className="text-[12px] text-ink-500">
        {block && shownReason === reason ? reason : null}
      </span>
    </div>
  );
}
