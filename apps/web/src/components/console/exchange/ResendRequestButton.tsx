'use client';

/**
 * Sends a request, or the answer to one, again. Shows the API's message when it fails.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { ExchangeRequestSchema } from '@/lib/exchange-schemas';

export function ResendRequestButton({
  requestId,
  peer,
}: Readonly<{ requestId: string; peer: string }>) {
  const t = useTranslations('console.exchange.requests');
  const tc = useTranslations('console');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function resend() {
    setBusy(true);
    setError(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/requests/${requestId}/resend`,
      'POST',
      ExchangeRequestSchema,
      {},
    );
    setBusy(false);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    router.refresh();
  }

  return (
    <span className="inline-flex flex-col items-start gap-0.5">
      <Button
        kind="soft"
        disabled={busy}
        aria-label={t('resend_named', { name: peer })}
        onClick={() => void resend()}
      >
        {busy ? t('resending') : t('resend')}
      </Button>
      {error ? (
        <span role="alert" className="text-[12px] text-rose-700">
          {error}
        </span>
      ) : null}
    </span>
  );
}
