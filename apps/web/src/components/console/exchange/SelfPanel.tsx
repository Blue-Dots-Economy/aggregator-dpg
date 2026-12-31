'use client';

/**
 * "This exchange": how other exchanges see it (name, key fingerprint, keep
 * time, record types offered) and a Publish action. Publish is offered only
 * when something is not published yet: the first publish, an item schema
 * added, changed or no longer offered, or a new keep time. It asks first.
 */

import { useId, useState, type ReactNode } from 'react';
import { useRouter } from 'next/navigation';
import { useFormatter, useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { I, type IconName } from '@/icons';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { ConsoleSection } from '@/components/console/ConsoleUi';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import {
  DEFAULT_PROJECTION_TTL,
  TTL_UNIT_SECONDS,
  formatTime,
  parseProjectionTtl,
  ttlParts,
  type TtlParts,
} from '@/lib/exchange-packs';
import { ExchangeSelfSchema, type ExchangeSelf } from '@/lib/exchange-schemas';
import { Fingerprint, Pill, type Tone } from './ExchangeUi';
import { SelfSchemas } from './SelfSchemas';

export function SelfPanel({ self }: Readonly<{ self: ExchangeSelf }>) {
  const t = useTranslations('console.exchange.self');
  const tc = useTranslations('console');
  const format = useFormatter();
  const router = useRouter();
  const start = ttlParts(self.projectionTtl ?? DEFAULT_PROJECTION_TTL);
  const [ttl, setTtl] = useState(String(start.count));
  const [unit, setUnit] = useState<TtlParts['unit']>(start.unit);
  const [ttlInvalid, setTtlInvalid] = useState(false);
  const ttlId = useId();
  const ttlErrorId = `${ttlId}-error`;
  const units: TtlParts['unit'][] =
    start.unit === 'second' ? ['second', 'minute', 'hour', 'day'] : ['minute', 'hour', 'day'];
  const ttlSeconds = (() => {
    const n = parseProjectionTtl(ttl);
    return n === null ? null : n * TTL_UNIT_SECONDS[unit];
  })();
  const ttlChanged = self.published && ttlSeconds !== null && ttlSeconds !== self.projectionTtl;
  const pending =
    !self.published || !self.changesKnown || self.unpublished.length > 0 || ttlChanged;
  const [confirm, setConfirm] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  function ask() {
    setNotice(null);
    setError(null);
    setTtlInvalid(ttlSeconds === null);
    if (ttlSeconds !== null) setConfirm(true);
  }

  async function publish() {
    const projectionTtl = ttlSeconds;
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
    return t(`ttl_${unit}`, { count });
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
        <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
          <p className="min-w-0">
            <span className="font-display text-[19px] font-bold text-ink-900">{self.name}</span>
            <span className="ml-2 font-mono text-[12.5px] text-ink-500">{self.id}</span>
          </p>
          {self.published && self.issuedAt ? (
            <p className="text-[12.5px] text-ink-500">
              {t('issued', { time: formatTime(format, self.issuedAt) })}
            </p>
          ) : null}
        </div>

        <dl className="grid gap-3 sm:grid-cols-3">
          <Fact icon="shield" label={t('fingerprint')} hint={t('fingerprint_hint')}>
            {self.keyFingerprint ? <Fingerprint value={self.keyFingerprint} /> : '—'}
          </Fact>
          <Fact icon="refresh" label={t('ttl')} hint={t('ttl_hint')}>
            {ttlText}
          </Fact>
          <Fact icon="globe" label={t('packs')} hint={t('packs_hint')}>
            {t('packs_count', { count: self.schemaPacks.length })}
          </Fact>
        </dl>

        {self.schemaPacks.length > 0 ? <SelfSchemas packs={self.schemaPacks} /> : null}

        <div className="rounded-[12px] border border-(--bd-border) bg-(--bd-bg) px-4 py-3.5">
          <form
            className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between"
            onSubmit={(e) => {
              e.preventDefault();
              ask();
            }}
          >
            <div className="min-w-0">
              <div className="flex items-center gap-2">
                <h3 className="text-[13.5px] font-semibold text-ink-900">{t('publish_heading')}</h3>
                <PublishStatus self={self} ttlChanged={ttlChanged} />
              </div>
              <p className="mt-0.5 text-[12px] text-ink-500">{t('publish_about')}</p>
            </div>
            <div className="flex shrink-0 flex-wrap items-center gap-2">
              <label
                htmlFor={ttlId}
                className="whitespace-nowrap text-[13px] font-medium text-ink-700"
              >
                {t('ttl_input')}
              </label>
              <div className="w-20 shrink-0">
                <input
                  id={ttlId}
                  className="bd-input"
                  inputMode="numeric"
                  value={ttl}
                  aria-invalid={ttlInvalid}
                  aria-describedby={ttlInvalid ? ttlErrorId : undefined}
                  onChange={(e) => {
                    setTtl(e.target.value);
                    setTtlInvalid(false);
                  }}
                />
              </div>
              <div className="w-28 shrink-0">
                <select
                  className="bd-input"
                  aria-label={t('ttl_unit')}
                  value={unit}
                  onChange={(e) => setUnit(units.find((u) => u === e.target.value) ?? unit)}
                >
                  {units.map((u) => (
                    <option key={u} value={u}>
                      {t(`unit_${u}`)}
                    </option>
                  ))}
                </select>
              </div>
              <Button type="submit" disabled={busy || !pending}>
                {t('publish')}
              </Button>
            </div>
          </form>
          {ttlInvalid ? (
            <p id={ttlErrorId} role="alert" className="mt-2 text-[13px] text-rose-700">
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

/** One fact about this exchange: an icon, its label, its value and a one-line note. */
function Fact({
  icon,
  label,
  hint,
  children,
}: Readonly<{ icon: IconName; label: string; hint: string; children: ReactNode }>) {
  const Icon = I[icon];
  return (
    <div className="flex min-w-0 gap-3 rounded-[12px] border border-(--bd-border) px-3.5 py-3">
      <span className="grid h-8 w-8 shrink-0 place-items-center rounded-full bg-(--bd-primary-50) text-primary-600">
        <Icon size={15} aria-hidden />
      </span>
      <div className="min-w-0">
        <dt className="text-[11.5px] font-semibold uppercase tracking-[0.05em] text-(--bd-fg-muted)">
          {label}
        </dt>
        <dd className="mt-0.5 text-[14px] font-medium text-ink-900">{children}</dd>
        <p className="mt-0.5 text-[12px] leading-snug text-ink-500">{hint}</p>
      </div>
    </div>
  );
}

/** Whether anything is waiting to be published: a chip, and what is waiting. */
function PublishStatus({
  self,
  ttlChanged,
}: Readonly<{ self: ExchangeSelf; ttlChanged: boolean }>) {
  const t = useTranslations('console.exchange.self');
  const lines: string[] = [];
  if (!self.published) lines.push(t('status_first'));
  else if (!self.changesKnown) lines.push(t('status_unknown'));
  else {
    for (const c of self.unpublished) {
      lines.push(
        t(`status_${c.change === 'added' || c.change === 'removed' ? c.change : 'changed'}`, {
          type: c.itemType,
        }),
      );
    }
    if (ttlChanged) lines.push(t('status_ttl'));
  }
  if (lines.length === 0) {
    return (
      <span data-testid="publish-status">
        <Pill tone="green">{t('status_current')}</Pill>
      </span>
    );
  }
  return (
    <span data-testid="publish-status" className="flex flex-wrap items-center gap-1.5">
      <Pill tone="amber">{t('status_pending')}</Pill>
      <span className="text-[12.5px] text-amber-800 dark:text-amber-300">{lines.join(' · ')}</span>
    </span>
  );
}
