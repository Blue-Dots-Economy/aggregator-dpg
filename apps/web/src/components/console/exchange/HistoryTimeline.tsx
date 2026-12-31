/**
 * An exchange's history as a vertical timeline: an icon and plain-language
 * line per event, who did it, when (relative, with the exact time in the
 * title), the status change as a pill, and for a failed event a short message
 * with the raw error behind a Details toggle.
 */

import { useFormatter, useTranslations } from 'next-intl';
import { I } from '@/icons';
import { cn } from '@/lib/cn';
import {
  PEER_ACTOR,
  SYNC_ACTOR,
  eventKind,
  formatTime,
  humaniseAction,
  type EventKind,
} from '@/lib/exchange-packs';
import type { ExchangeEvent } from '@/lib/exchange-schemas';

const ICON_TONE: Readonly<Record<EventKind['tone'], string>> = {
  blue: 'bg-(--bd-tint-primary) text-primary-600 dark:text-indigo-300',
  green: 'bg-(--bd-tint-emerald) text-emerald-700 dark:text-emerald-300',
  amber: 'bg-(--bd-tint-amber) text-amber-700 dark:text-amber-300',
  red: 'bg-(--bd-tint-rose) text-rose-700 dark:text-rose-300',
  grey: 'bg-ink-100 text-ink-600',
};

/** Events whose failure means something was not written down. */
const SAVE_KINDS = new Set([
  'accepted_received',
  'request_received',
  'mappings',
  'denied_received',
  'withdrawn_received',
]);

/**
 * @param props.events - The history, newest first.
 * @param props.peer - The other exchange's name, for "Approved by …".
 * @param props.now - The time to measure "x ago" from.
 */
export function HistoryTimeline({
  events,
  peer,
  now,
}: Readonly<{ events: readonly ExchangeEvent[]; peer: string; now: Date }>) {
  const t = useTranslations('console.exchange.timeline');
  const td = useTranslations('console.exchange.detail');
  const format = useFormatter();

  return (
    <ol className="flex flex-col">
      {events.map((e, i) => {
        const kind = eventKind(e.action, e.schemaPacks ?? null);
        const failed = e.result !== 'ok' || Boolean(e.error);
        const Icon = failed ? I.alert : I[kind?.icon ?? 'spark'];
        const tone = failed ? 'amber' : (kind?.tone ?? 'grey');
        const date = new Date(e.time);
        const valid = !Number.isNaN(date.getTime());
        const change =
          e.statusBefore || e.statusAfter
            ? [e.statusBefore, e.statusAfter].filter(Boolean).join(' → ')
            : '';
        return (
          <li
            key={`${e.time}-${e.action}-${e.requestId ?? ''}-${i}`}
            className="relative flex gap-3.5 pb-5 last:pb-0"
          >
            {i < events.length - 1 ? (
              <span
                aria-hidden
                className="absolute top-8 bottom-0 left-4 w-px -translate-x-1/2 bg-(--bd-border)"
              />
            ) : null}
            <span
              className={cn(
                'grid h-8 w-8 shrink-0 place-items-center rounded-full',
                ICON_TONE[tone],
              )}
            >
              <Icon size={15} aria-hidden />
            </span>
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-baseline justify-between gap-x-3">
                <p className="text-[14px] font-semibold text-ink-900">
                  {kind ? t(kind.key, { peer }) : humaniseAction(e.action)}
                </p>
                <time
                  dateTime={e.time}
                  title={formatTime(format, e.time)}
                  className="text-[12.5px] text-ink-500"
                >
                  {valid ? format.relativeTime(date, now) : e.time}
                </time>
              </div>
              <p className="mt-0.5 text-[12.5px] text-ink-500">
                {e.actor === PEER_ACTOR
                  ? td('by_peer', { id: e.exchangeId })
                  : e.actor === SYNC_ACTOR
                    ? t('by_sync')
                    : t('by', { actor: e.actor })}
              </p>
              {change ? (
                <p className="mt-1.5">
                  <span className="inline-flex rounded-full bg-ink-100 px-2 py-0.5 text-[11.5px] font-medium text-ink-600">
                    {change}
                  </span>
                </p>
              ) : null}
              {failed ? (
                <div className="mt-1.5 text-[13px] text-amber-700 dark:text-amber-300">
                  <p className="font-medium">
                    {kind && SAVE_KINDS.has(kind.key) ? t('failed_save') : t('failed')}
                  </p>
                  <details className="mt-0.5">
                    <summary className="cursor-pointer text-[12.5px] text-ink-500 hover:text-ink-900">
                      {t('details')}
                    </summary>
                    <pre className="mt-1 rounded-lg bg-(--bd-bg) p-2.5 font-mono text-[12px] whitespace-pre-wrap text-ink-700 [overflow-wrap:anywhere]">
                      {e.error ?? e.result}
                    </pre>
                  </details>
                </div>
              ) : null}
            </div>
          </li>
        );
      })}
    </ol>
  );
}
