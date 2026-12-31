/**
 * One request, sent or received, as a card: the other exchange, which way it
 * went, its state, the packs, when it was issued, and how delivery went (a
 * failure is a short line with the raw error behind a Details toggle), with
 * Resend where it applies. Our own pending request also has Edit mappings and
 * Withdraw; a request the other exchange withdrew says so.
 */

import { useFormatter, useTranslations } from 'next-intl';
import { I } from '@/icons';
import { canResend, formatTime } from '@/lib/exchange-packs';
import type { ExchangeRequest } from '@/lib/exchange-schemas';
import { ExchangeStatePill, PackList } from './ExchangeUi';
import { OutgoingRequestActions } from './OutgoingRequestActions';
import { ResendRequestButton } from './ResendRequestButton';

export function RequestCard({ request: r }: Readonly<{ request: ExchangeRequest }>) {
  const t = useTranslations('console.exchange');
  const format = useFormatter();
  const incoming = r.direction === 'incoming';
  const Arrow = incoming ? I.arrowL : I.arrowR;
  return (
    <article className="bd-card bd-shadow flex flex-col gap-3 p-5">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-mono text-[14px] font-semibold text-ink-900 break-all">{r.peer}</h3>
          <p className="mt-1 inline-flex items-center gap-1.5 text-[12.5px] text-ink-500">
            <Arrow size={13} aria-hidden />
            {t(`direction.${incoming ? 'incoming' : 'outgoing'}`)}
            <span aria-hidden>·</span>
            <time dateTime={r.issuedAt} title={r.issuedAt}>
              {formatTime(format, r.issuedAt)}
            </time>
          </p>
        </div>
        <ExchangeStatePill status={r.state} />
      </header>
      <PackList packs={r.state === 'granted' ? r.grantedPacks : r.schemaPacks} />
      {incoming && r.state === 'withdrawn' ? (
        <p className="text-[13px] font-medium text-ink-600">
          {t('requests.withdrawn_by', { name: r.peer })}
        </p>
      ) : null}
      {!incoming && r.state === 'pending' ? <OutgoingRequestActions request={r} /> : null}
      {r.deliveryError || r.deliveredAt || canResend(r) ? (
        <footer className="flex flex-wrap items-start justify-between gap-3 border-t border-(--bd-border-soft) pt-3">
          <div className="min-w-0 text-[12.5px]">
            <DeliveryState request={r} />
          </div>
          {canResend(r) ? <ResendRequestButton requestId={r.requestId} peer={r.peer} /> : null}
        </footer>
      ) : null}
    </article>
  );
}

/** Whether a request (or its answer) reached the other exchange. */
function DeliveryState({ request: r }: Readonly<{ request: ExchangeRequest }>) {
  const t = useTranslations('console.exchange');
  if (r.deliveryError) {
    return (
      <div className="text-amber-700 dark:text-amber-300">
        <p className="inline-flex items-center gap-1.5 font-medium">
          <I.alert size={14} aria-hidden />
          {t('requests.delivery_failed')}
        </p>
        <details className="mt-0.5">
          <summary className="cursor-pointer text-ink-500 hover:text-ink-900">
            {t('timeline.details')}
          </summary>
          <pre className="mt-1 rounded-lg bg-(--bd-bg) p-2.5 font-mono text-[12px] whitespace-pre-wrap text-ink-700 [overflow-wrap:anywhere]">
            {r.deliveryError}
          </pre>
        </details>
      </div>
    );
  }
  if (r.deliveredAt) {
    return (
      <p className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-300">
        <I.check size={14} aria-hidden />
        {t('requests.delivered')}
      </p>
    );
  }
  return <p className="text-ink-500">{t('requests.not_delivered')}</p>;
}
