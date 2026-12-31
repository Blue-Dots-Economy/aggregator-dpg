'use client';

/**
 * A small icon button that copies a value to the clipboard and says so for a
 * moment ("Copied"), to screen readers too.
 */

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { I } from '@/icons';

/**
 * @param props.value - The text to copy.
 * @param props.label - Accessible name, e.g. "Copy key fingerprint".
 */
export function CopyButton({ value, label }: Readonly<{ value: string; label: string }>) {
  const t = useTranslations('console.exchange.copy');
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(
    () => () => {
      if (timer.current) clearTimeout(timer.current);
    },
    [],
  );

  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
    } catch {
      return;
    }
    setCopied(true);
    if (timer.current) clearTimeout(timer.current);
    timer.current = setTimeout(() => setCopied(false), 1500);
  }

  return (
    <>
      <button
        type="button"
        aria-label={label}
        title={label}
        onClick={() => void copy()}
        className="inline-grid h-6 w-6 shrink-0 place-items-center rounded-md text-ink-500 transition-colors hover:bg-ink-100 hover:text-ink-900 focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-primary"
      >
        {copied ? (
          <I.check size={14} className="text-emerald-600" aria-hidden />
        ) : (
          <I.copy size={14} aria-hidden />
        )}
      </button>
      <span aria-live="polite" className="sr-only">
        {copied ? t('copied') : ''}
      </span>
    </>
  );
}
