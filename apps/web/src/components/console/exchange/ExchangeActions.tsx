'use client';

/**
 * Sync now, suspend, resume and remove for one exchange, each answered with
 * what the Adapter did. Suspend and remove ask for confirmation first. Sync now
 * is offered for an active exchange we copy records from.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, EXCHANGE_HREF, exchangeErrorText } from '@/lib/exchange-client';
import { ExchangeActionResultSchema } from '@/lib/exchange-schemas';

type Action = 'sync' | 'suspend' | 'resume' | 'remove';

export function ExchangeActions({
  id,
  status,
  canSync = false,
}: Readonly<{ id: string; status: string; canSync?: boolean }>) {
  const t = useTranslations('console.exchange.detail');
  const tc = useTranslations('console');
  const router = useRouter();
  const [confirm, setConfirm] = useState<'suspend' | 'remove' | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  async function run(action: Action) {
    setBusy(true);
    setError(null);
    setNotice(null);
    const url = `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}`;
    const r =
      action === 'remove'
        ? await sendConsole(url, 'DELETE', ExchangeActionResultSchema, {})
        : await sendConsole(`${url}/${action}`, 'POST', ExchangeActionResultSchema, {});
    setBusy(false);
    setConfirm(null);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    if (action === 'remove') {
      router.push(EXCHANGE_HREF);
      return;
    }
    setNotice(
      action === 'suspend'
        ? t('deleted_count', { count: r.data.deleted ?? 0 })
        : action === 'sync'
          ? t('sync_started')
          : t('resumed'),
    );
    router.refresh();
  }

  return (
    <div className="flex flex-col gap-2">
      <div className="flex flex-wrap gap-2">
        {status === 'active' && canSync ? (
          <Button kind="soft" disabled={busy} onClick={() => void run('sync')}>
            {t('sync')}
          </Button>
        ) : null}
        {status === 'active' ? (
          <Button kind="ghost" disabled={busy} onClick={() => setConfirm('suspend')}>
            {t('suspend')}
          </Button>
        ) : null}
        {status === 'suspended' ? (
          <Button kind="soft" disabled={busy} onClick={() => void run('resume')}>
            {t('resume')}
          </Button>
        ) : null}
        <Button kind="danger" disabled={busy} onClick={() => setConfirm('remove')}>
          {t('remove')}
        </Button>
      </div>
      {notice ? (
        <p role="status" className="text-[13px] text-emerald-700">
          {notice}
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirm === 'suspend'}
        title={t('suspend_title')}
        body={t('suspend_body')}
        confirmLabel={t('suspend')}
        cancelLabel={t('cancel')}
        busy={busy}
        onConfirm={() => void run('suspend')}
        onCancel={() => setConfirm(null)}
      />
      <ConfirmDialog
        open={confirm === 'remove'}
        title={t('remove_title')}
        body={t('remove_body')}
        confirmLabel={t('remove')}
        cancelLabel={t('cancel')}
        danger
        busy={busy}
        onConfirm={() => void run('remove')}
        onCancel={() => setConfirm(null)}
      />
    </div>
  );
}
