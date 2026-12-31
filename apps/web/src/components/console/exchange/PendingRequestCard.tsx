'use client';

/**
 * An incoming request waiting for approval: the sender, the packs it asks for
 * (ticked, all by default), Approve and Reject.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { NOT_PENDING_CODE } from '@/lib/exchange-mapping';
import { formatTime, packLabel } from '@/lib/exchange-packs';
import { ExchangeStatePill } from './ExchangeUi';
import { ExchangeRequestSchema, type ExchangeRequest } from '@/lib/exchange-schemas';

export function PendingRequestCard({ request }: Readonly<{ request: ExchangeRequest }>) {
  const t = useTranslations('console.exchange.requests');
  const tc = useTranslations('console');
  const format = useFormatter();
  const router = useRouter();
  const [selected, setSelected] = useState<string[]>([...request.schemaPacks]);
  const [confirmReject, setConfirmReject] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function decide(action: 'approve' | 'reject') {
    setBusy(true);
    setError(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/requests/${request.requestId}/${action}`,
      'POST',
      ExchangeRequestSchema,
      action === 'approve' ? { schemaPacks: selected } : {},
    );
    setBusy(false);
    setConfirmReject(false);
    if (!r.ok) {
      setError(r.error.code === NOT_PENDING_CODE ? t('not_pending') : exchangeErrorText(r, tc));
      return;
    }
    router.refresh();
  }

  return (
    <article className="bd-card bd-shadow p-5 flex flex-col gap-4">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h3 className="font-display font-bold text-[15px] text-ink-900 wrap-break-word">
            {t('from', { name: request.peer })}
          </h3>
          <p className="mt-0.5 text-[12.5px] text-ink-500">
            {t('received', { time: formatTime(format, request.issuedAt) })}
          </p>
        </div>
        <ExchangeStatePill status={request.state} />
      </header>
      <fieldset className="flex flex-col gap-2">
        <legend className="mb-1 text-[12.5px] font-medium text-(--bd-fg-muted)">
          {t('asks_for')}
        </legend>
        <div className="flex flex-wrap gap-2">
          {request.schemaPacks.map((p) => (
            <label
              key={p}
              title={p}
              className="inline-flex max-w-full cursor-pointer items-center gap-2 rounded-full border border-(--bd-border) bg-(--bd-primary-50) px-3 py-1.5 text-[12.5px] font-medium text-ink-800 has-checked:border-primary has-focus-visible:outline-2 has-focus-visible:outline-primary"
            >
              <input
                type="checkbox"
                checked={selected.includes(p)}
                onChange={(e) =>
                  setSelected((prev) =>
                    e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                  )
                }
              />
              <span className="truncate">{packLabel(p)}</span>
            </label>
          ))}
        </div>
      </fieldset>
      <div className="flex flex-wrap gap-2">
        <Button disabled={busy || selected.length === 0} onClick={() => void decide('approve')}>
          {selected.length === request.schemaPacks.length
            ? t('approve')
            : t('approve_n', { selected: selected.length, total: request.schemaPacks.length })}
        </Button>
        <Button kind="danger" disabled={busy} onClick={() => setConfirmReject(true)}>
          {t('reject')}
        </Button>
      </div>
      {error ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmReject}
        title={t('reject_title')}
        body={t('reject_body', { name: request.peer })}
        confirmLabel={t('reject')}
        cancelLabel={tc('exchange.detail.cancel')}
        danger
        busy={busy}
        onConfirm={() => void decide('reject')}
        onCancel={() => setConfirmReject(false)}
      />
    </article>
  );
}
