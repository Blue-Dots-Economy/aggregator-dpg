'use client';

/**
 * The Verify action beside the verification tabs; it reads Revoke when one Verified profile is selected.
 *
 * It runs only for exactly one Verify-able profile. Otherwise the button explains
 * why in a tooltip that opens at once on hover, keyboard focus or tap.
 */

import { useId, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Ban, ShieldCheck } from 'lucide-react';
import { Button } from '../ui/Button';
import {
  VERIFY_BLOCK_KEYS,
  verifyAction,
  verifyBlock,
  type VerifyCandidate,
} from '../../lib/row-verification';

export function VerifyButton({
  selected,
  onVerify,
}: Readonly<{
  /** The selected rows. */
  selected: readonly VerifyCandidate[];
  /** Opens the verify popup for the one selected profile. */
  onVerify: () => void;
}>) {
  const t = useTranslations('dashboard.verify');
  const tooltipId = useId();
  const block = verifyBlock(selected);
  const revoke = verifyAction(selected) === 'revoke';
  const reason = block ? t(VERIFY_BLOCK_KEYS[block]) : null;
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [tappedReason, setTappedReason] = useState<string | null>(null);
  const [dismissedReason, setDismissedReason] = useState<string | null>(null);
  const open =
    reason !== null &&
    dismissedReason !== reason &&
    (hovered || focused || tappedReason === reason);

  return (
    <div
      className="relative ml-auto"
      onPointerEnter={() => {
        setHovered(true);
        setDismissedReason(null);
      }}
      onPointerLeave={() => setHovered(false)}
    >
      <Button
        kind={revoke ? 'ghost' : 'primary'}
        icon={revoke ? <Ban size={14} aria-hidden="true" /> : <ShieldCheck size={14} />}
        aria-disabled={block !== null}
        aria-describedby={reason ? tooltipId : undefined}
        onFocus={() => {
          setFocused(true);
          setDismissedReason(null);
        }}
        onBlur={() => {
          setFocused(false);
          setTappedReason(null);
        }}
        onKeyDown={(e) => {
          if (e.key === 'Escape') setDismissedReason(reason);
        }}
        onClick={() => {
          if (!block) return onVerify();
          setDismissedReason(null);
          setTappedReason(reason);
        }}
        className={`min-h-11 px-3 py-1.5 text-[12.5px] sm:min-h-0 ${revoke ? 'border-rose-200 text-rose-600 hover:bg-rose-50' : ''} ${block ? 'cursor-not-allowed opacity-50' : ''}`}
      >
        {t(revoke ? 'revoke' : 'verify')}
      </Button>
      {reason && (
        <span
          id={tooltipId}
          role="tooltip"
          className={`absolute right-0 top-full z-20 mt-1.5 w-max max-w-[min(18rem,calc(100vw-2.5rem))] rounded-md bg-ink-900 px-2.5 py-1.5 text-[12px] leading-snug text-white shadow-md ring-1 ring-white/10 ${open ? 'block' : 'hidden'}`}
        >
          {reason}
        </span>
      )}
    </div>
  );
}
