'use client';

/**
 * An incoming request waiting for approval: the sender, the packs it asks for
 * (ticked, all by default), Approve and Reject.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { shortPack } from '@/lib/exchange-packs';
import { ExchangeRequestSchema, type ExchangeRequest } from '@/lib/exchange-schemas';

export function PendingRequestCard({ request }: Readonly<{ request: ExchangeRequest }>) {
  const t = useTranslations('console.exchange.requests');
  const tc = useTranslations('console');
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
      setError(exchangeErrorText(r, tc));
      return;
    }
    router.refresh();
  }

  return (
    <article className="bd-card bd-shadow p-5 flex flex-col gap-3">
      <h3 className="font-display font-bold text-[15px] text-ink-900">
        {t('from', { name: request.peer })}
      </h3>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-[12px] font-semibold uppercase tracking-[0.06em] text-(--bd-fg-muted) mb-1">
          {t('asks_for')}
        </legend>
        {request.schemaPacks.map((p) => (
          <label key={p} title={p} className="flex items-center gap-2 text-[13.5px]">
            <input
              type="checkbox"
              checked={selected.includes(p)}
              onChange={(e) =>
                setSelected((prev) =>
                  e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                )
              }
            />
            <span className="font-mono text-[12.5px]">{shortPack(p)}</span>
          </label>
        ))}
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
