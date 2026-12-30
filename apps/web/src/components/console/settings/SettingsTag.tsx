/**
 * The small coloured tag the Verification settings show beside a value.
 * No client state, so it renders in server and client components alike.
 */

import type { ReactNode } from 'react';

/** The colours a tag can have. */
export type SettingsTagTone = 'green' | 'blue' | 'grey' | 'amber';

const TONES: Readonly<Record<SettingsTagTone, string>> = {
  green: 'bg-emerald-50 text-emerald-800',
  blue: 'bg-(--bd-primary-50) text-(--bd-primary-600)',
  grey: 'bg-ink-50 text-ink-700',
  amber: 'bg-amber-50 text-amber-800',
};

/**
 * Renders a small tag.
 *
 * @param props.tone - The tag's colour.
 */
export function SettingsTag({
  tone,
  children,
}: Readonly<{ tone: SettingsTagTone; children: ReactNode }>) {
  return (
    <span
      className={`inline-flex items-center gap-1 whitespace-nowrap rounded-full px-2 py-0.5 text-[11.5px] font-bold ${TONES[tone]}`}
    >
      {children}
    </span>
  );
}
