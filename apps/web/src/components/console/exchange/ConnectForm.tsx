'use client';

/**
 * Connect to another exchange: check it by id, tick the packs to copy, say
 * where each lands, and send the request. The other exchange decides.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { ConsoleSection, DetailList } from '@/components/console/ConsoleUi';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { shortPack } from '@/lib/exchange-packs';
import { ExchangePreviewSchema, type ExchangePreview } from '@/lib/exchange-schemas';
import { ExchangeStatePill } from './ExchangeUi';
import {
  MappingFields,
  draftsToMappings,
  isHttpsOrEmpty,
  type MappingDraft,
} from './MappingFields';

/** The answer to connecting is not read; the Requests page shows it. */
const SentSchema = z.object({}).passthrough();

/** The descriptor status that allows connecting. */
const ACTIVE = 'Active';

/** Where the browser goes after a request is sent. */
const REQUESTS_HREF = '/console/exchange/requests';

export function ConnectForm() {
  const t = useTranslations('console.exchange.connect');
  const tc = useTranslations('console');
  const router = useRouter();
  const [domain, setDomain] = useState('');
  const [preview, setPreview] = useState<ExchangePreview | null>(null);
  const [packs, setPacks] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({});
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [busy, setBusy] = useState<'check' | 'send' | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function check() {
    setBusy('check');
    setError(null);
    setPreview(null);
    setPacks([]);
    setDrafts({});
    setInvalid({});
    const r = await sendConsole(`${EXCHANGE_BFF}/preview`, 'POST', ExchangePreviewSchema, {
      domain: domain.trim(),
    });
    setBusy(null);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    setPreview(r.data);
  }

  async function send() {
    if (!preview) return;
    const ticked = preview.schemaPacks.filter((p) => packs.includes(p));
    const bad = Object.fromEntries(
      ticked.map((p) => [p, !isHttpsOrEmpty(drafts[p]?.mapping ?? '')] as const),
    );
    setInvalid(bad);
    if (Object.values(bad).some(Boolean)) return;
    setBusy('send');
    setError(null);
    const r = await sendConsole(`${EXCHANGE_BFF}/exchanges`, 'POST', SentSchema, {
      domain: preview.id,
      schemaPacks: ticked,
      mappings: draftsToMappings(ticked, drafts),
    });
    setBusy(null);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    router.push(REQUESTS_HREF);
  }

  const active = preview?.status === ACTIVE;
  const ticked = preview ? preview.schemaPacks.filter((p) => packs.includes(p)) : [];

  return (
    <div className="flex flex-col gap-4">
      <ConsoleSection>
        <form
          className="flex flex-col gap-2 sm:flex-row sm:items-end"
          onSubmit={(e) => {
            e.preventDefault();
            if (domain.trim() !== '') void check();
          }}
        >
          <label className="flex-1 text-[13px] font-medium text-ink-700">
            {t('id_label')}
            <input
              className="bd-input mt-1"
              value={domain}
              placeholder={t('id_placeholder')}
              onChange={(e) => setDomain(e.target.value)}
            />
          </label>
          <Button type="submit" disabled={busy !== null || domain.trim() === ''}>
            {busy === 'check' ? t('checking') : t('check')}
          </Button>
        </form>
      </ConsoleSection>

      {preview ? (
        <>
          <ConsoleSection title={preview.name}>
            <DetailList
              items={[
                { label: t('name'), value: preview.name },
                { label: t('operator'), value: preview.operator },
                {
                  label: t('status'),
                  value: <ExchangeStatePill status={preview.status.toLowerCase()} />,
                },
                {
                  label: t('fingerprint'),
                  value: <span className="font-mono text-[12.5px]">{preview.keyFingerprint}</span>,
                },
                { label: t('revision'), value: preview.revision },
                {
                  label: t('age_gated'),
                  value:
                    preview.ageGatedDomains.length > 0 ? preview.ageGatedDomains.join(', ') : '—',
                },
              ]}
            />
            <p className="mt-4 text-[13px] text-ink-500">{t('compare_note')}</p>
            {active ? null : (
              <p role="alert" className="mt-2 text-[13px] text-rose-700">
                {t('not_active', { status: preview.status })}
              </p>
            )}
          </ConsoleSection>

          <ConsoleSection title={t('packs')}>
            {preview.schemaPacks.length === 0 ? (
              <p className="text-[13.5px] text-ink-500">{t('packs_none')}</p>
            ) : (
              <ul className="flex flex-col gap-2">
                {preview.schemaPacks.map((p) => (
                  <li key={p}>
                    <label className="flex items-center gap-2 text-[13.5px]" title={p}>
                      <input
                        type="checkbox"
                        checked={packs.includes(p)}
                        onChange={(e) =>
                          setPacks((prev) =>
                            e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                          )
                        }
                      />
                      <span className="font-mono text-[12.5px]">{shortPack(p)}</span>
                    </label>
                  </li>
                ))}
              </ul>
            )}
          </ConsoleSection>

          {ticked.length > 0 ? (
            <ConsoleSection title={t('mapping_heading')}>
              <MappingFields
                packs={ticked}
                ownSchemas={preview.ownSchemas}
                value={drafts}
                invalidFile={invalid}
                onChange={(pack, next) => setDrafts((prev) => ({ ...prev, [pack]: next }))}
              />
            </ConsoleSection>
          ) : null}

          <div className="flex flex-col items-start gap-2">
            <Button
              disabled={busy !== null || !active || ticked.length === 0}
              onClick={() => void send()}
            >
              {busy === 'send' ? t('sending') : t('send')}
            </Button>
          </div>
        </>
      ) : null}

      {error ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
