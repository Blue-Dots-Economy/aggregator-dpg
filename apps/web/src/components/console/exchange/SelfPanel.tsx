'use client';

/**
 * "This exchange": its id, name and publishing state, with a Publish action.
 * Publishing registers this exchange the first time, then signs and writes its
 * documents at the next revision, so it asks for confirmation first.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ConsoleSection } from '@/components/console/ConsoleUi';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import {
  DEFAULT_PROJECTION_TTL,
  formatTime,
  parseProjectionTtl,
  ttlParts,
} from '@/lib/exchange-packs';
import { ExchangeSelfSchema, type ExchangeSelf } from '@/lib/exchange-schemas';
import { Fingerprint, Pill, type Tone } from './ExchangeUi';
import { SelfSchemas } from './SelfSchemas';

export function SelfPanel({ self }: Readonly<{ self: ExchangeSelf }>) {
  const t = useTranslations('console.exchange.self');
  const tc = useTranslations('console');
  const format = useFormatter();
  const router = useRouter();
  const [ttl, setTtl] = useState(String(self.projectionTtl ?? DEFAULT_PROJECTION_TTL));
  const [ttlInvalid, setTtlInvalid] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function ask() {
    setNotice(null);
    setError(null);
    const parsed = parseProjectionTtl(ttl);
    setTtlInvalid(parsed === null);
    if (parsed !== null) setConfirm(true);
  }

  async function publish() {
    const projectionTtl = parseProjectionTtl(ttl);
    if (projectionTtl === null) return;
    setBusy(true);
    setError(null);
    const r = await sendConsole(`${EXCHANGE_BFF}/self/publish`, 'POST', ExchangeSelfSchema, {
      projectionTtl,
    });
    setBusy(false);
    setConfirm(false);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    setNotice(t('published', { revision: r.data.revision ?? 0 }));
    router.refresh();
  }

  let state = t('state_not_registered');
  let tone: Tone = 'grey';
  if (self.published) {
    state = t('state_published', { revision: self.revision ?? 0 });
    tone = 'green';
  } else if (self.registered) {
    state = t('state_registered');
    tone = 'amber';
  }
  const ttlText = (() => {
    if (self.projectionTtl === undefined) return '—';
    const { unit, count } = ttlParts(self.projectionTtl);
    return t(`ttl_${unit}`, { count, seconds: self.projectionTtl });
  })();

  return (
    <ConsoleSection
      title={t('title')}
      action={
        <Pill tone={tone} testId="self-state">
          {state}
        </Pill>
      }
    >
      <div className="flex flex-col gap-5">
        <div className="flex flex-wrap items-start justify-between gap-x-6 gap-y-3">
          <div className="min-w-0">
            <p className="font-display text-[20px] font-bold leading-tight text-ink-900">
              {self.name}
            </p>
            <p className="mt-0.5 font-mono text-[12.5px] text-ink-500">{self.id}</p>
          </div>
          {self.published && self.issuedAt ? (
            <p className="text-[12.5px] text-ink-500">
              {t('issued', { time: formatTime(format, self.issuedAt) })}
            </p>
          ) : null}
        </div>
        <dl className="grid gap-4 sm:grid-cols-2">
          <div className="min-w-0 rounded-[12px] bg-(--bd-primary-50) px-4 py-3">
            <dt className="text-[12px] font-medium text-(--bd-fg-muted)">{t('fingerprint')}</dt>
            <dd className="mt-1 text-[14px] text-ink-900">
              {self.keyFingerprint ? <Fingerprint value={self.keyFingerprint} /> : '—'}
            </dd>
          </div>
          <div className="min-w-0 rounded-[12px] bg-(--bd-primary-50) px-4 py-3">
            <dt className="text-[12px] font-medium text-(--bd-fg-muted)">{t('ttl')}</dt>
            <dd className="mt-1 text-[14px] text-ink-900">{ttlText}</dd>
          </div>
        </dl>
        <div>
          <h3 className="text-[13.5px] font-semibold text-ink-900">{t('packs')}</h3>
          {self.schemaPacks.length > 0 ? (
            <>
              <p className="mb-2 text-[12.5px] text-ink-500">{t('packs_hint')}</p>
              <SelfSchemas packs={self.schemaPacks} />
            </>
          ) : (
            <p className="mt-1 text-[13px] text-ink-400">{t('packs_none')}</p>
          )}
        </div>
        <div className="rounded-[12px] border border-(--bd-border) bg-(--bd-bg) p-4">
          <h3 className="text-[13.5px] font-semibold text-ink-900">{t('publish_heading')}</h3>
          <p className="mt-0.5 text-[12.5px] text-ink-500">{t('publish_body')}</p>
          <form
            className="mt-3 flex flex-col gap-2 sm:flex-row sm:items-end"
            onSubmit={(e) => {
              e.preventDefault();
              ask();
            }}
          >
            <label className="text-[13px] font-medium text-ink-700">
              {t('ttl_input')}
              <input
                className="bd-input mt-1 sm:w-48"
                inputMode="numeric"
                value={ttl}
                aria-invalid={ttlInvalid}
                aria-describedby={ttlInvalid ? 'self-ttl-error' : undefined}
                onChange={(e) => setTtl(e.target.value)}
              />
            </label>
            <Button type="submit" disabled={busy}>
              {t('publish')}
            </Button>
          </form>
          {ttlInvalid ? (
            <p id="self-ttl-error" role="alert" className="mt-2 text-[13px] text-rose-700">
              {t('ttl_invalid')}
            </p>
          ) : null}
          {notice ? (
            <p role="status" className="mt-2 text-[13px] text-emerald-700">
              {notice}
            </p>
          ) : null}
          {error ? (
            <p role="alert" className="mt-2 text-[13px] text-rose-700">
              {error}
            </p>
          ) : null}
        </div>
      </div>
      <ConfirmDialog
        open={confirm}
        title={t('publish_title')}
        body={t('publish_body')}
        confirmLabel={t('publish')}
        cancelLabel={t('cancel')}
        busy={busy}
        onConfirm={() => void publish()}
        onCancel={() => setConfirm(false)}
      />
    </ConsoleSection>
  );
}
