'use client';

/**
 * The schema checks of the packs we copy from an exchange. A paused pack shows
 * why it paused (a breaking schema change, with what changed, or too many
 * failed records), a link to its mapping and Resume sync. A newer version the
 * other exchange publishes is noted. Nothing is shown when every pack is fine.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { shortPack } from '@/lib/exchange-packs';
import { ExchangeSchema, type SchemaCheck, type SchemaDiff } from '@/lib/exchange-schemas';

/** The id of the section holding the mappings, which Fix mapping links to. */
export const MAPPINGS_ANCHOR = 'data-flow';

function DiffLines({ title, diff }: Readonly<{ title: string; diff: SchemaDiff | undefined }>) {
  const t = useTranslations('console.exchange.checks');
  if (!diff) return null;
  const lines = [
    diff.removed.length > 0 ? t('removed', { fields: diff.removed.join(', ') }) : null,
    diff.retyped.length > 0
      ? t('retyped', {
          fields: diff.retyped.map((r) => `${r.field} (${r.from} → ${r.to})`).join(', '),
        })
      : null,
    diff.requiredAdded.length > 0 ? t('required', { fields: diff.requiredAdded.join(', ') }) : null,
    diff.added.length > 0 ? t('added', { fields: diff.added.join(', ') }) : null,
  ].filter((l): l is string => l !== null);
  if (lines.length === 0) return null;
  return (
    <div className="mt-2">
      <p className="text-[12.5px] font-semibold text-ink-700">{title}</p>
      <ul className="mt-0.5 list-disc pl-5 text-[13px] text-ink-700">
        {lines.map((l) => (
          <li key={l}>{l}</li>
        ))}
      </ul>
    </div>
  );
}

function PausedCheck({
  id,
  peer,
  check,
}: Readonly<{ id: string; peer: string; check: SchemaCheck }>) {
  const t = useTranslations('console.exchange.checks');
  const tc = useTranslations('console');
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const pack = shortPack(check.schemaPack);

  async function resume() {
    setBusy(true);
    setError(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}/packs/resume`,
      'POST',
      ExchangeSchema,
      { schemaPack: check.schemaPack },
    );
    setBusy(false);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    setNotice(t('resumed'));
    router.refresh();
  }

  return (
    <div
      role="region"
      aria-label={t('paused_title', { pack })}
      className="rounded-xl border border-rose-200 bg-(--bd-tint-rose) p-4 dark:border-rose-900"
    >
      <p className="text-[14px] font-semibold text-rose-800 dark:text-rose-200">
        {t('paused_title', { pack })}
      </p>
      <p className="mt-1 text-[13px] text-ink-700">
        {check.reason === 'failures'
          ? t('reason_failures', { failed: check.failed ?? 0, seen: check.seen ?? 0 })
          : t('reason_schema', { peer })}
      </p>
      {check.breaking.length > 0 ? (
        <p className="mt-2 text-[13px] font-medium text-rose-800 dark:text-rose-200">
          {t('breaking', { fields: check.breaking.join(', ') })}
        </p>
      ) : null}
      <DiffLines title={t('theirs')} diff={check.diff?.theirs} />
      <DiffLines title={t('ours')} diff={check.diff?.ours} />
      <div className="mt-3 flex flex-wrap gap-2">
        <a
          href={`#${MAPPINGS_ANCHOR}`}
          className="inline-flex items-center rounded-lg px-3 py-1.5 text-[13px] font-medium text-primary-600 hover:underline"
        >
          {t('fix')}
        </a>
        <Button kind="soft" disabled={busy} onClick={() => void resume()}>
          {t('resume')}
        </Button>
      </div>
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
  );
}

/**
 * @param props.id - The exchange id.
 * @param props.peer - The exchange's name, for the messages.
 * @param props.checks - Its packs' schema checks.
 */
export function SchemaChecksBanner({
  id,
  peer,
  checks,
}: Readonly<{ id: string; peer: string; checks: readonly SchemaCheck[] }>) {
  const t = useTranslations('console.exchange.checks');
  const paused = checks.filter((c) => c.state === 'paused');
  const newer = checks.flatMap((c) => c.newerPacks);
  if (paused.length === 0 && newer.length === 0) return null;
  return (
    <div className="flex flex-col gap-3">
      {paused.map((c) => (
        <PausedCheck key={c.schemaPack} id={id} peer={peer} check={c} />
      ))}
      {newer.map((p) => (
        <p key={p} role="note" className="text-[13px] text-ink-600">
          {t('newer', { peer, pack: shortPack(p) })}
        </p>
      ))}
    </div>
  );
}
