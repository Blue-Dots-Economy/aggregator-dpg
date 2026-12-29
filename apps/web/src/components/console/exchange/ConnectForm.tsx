'use client';

/**
 * Connect to another exchange: check it by id, tick the packs to copy, say
 * where each lands, and send the request. The other exchange decides.
 */

import { useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import { Button } from '@/components/ui/Button';
import { ConsoleSection, DetailList } from '@/components/console/ConsoleUi';
import { sendConsole, type ConsoleError } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { packLabel, shortPack } from '@/lib/exchange-packs';
import {
  PACKS_ALREADY_GRANTED_CODE,
  REQUEST_PENDING_CODE,
  mappingProblems,
  refusedPacks,
} from '@/lib/exchange-mapping';
import {
  ExchangePreviewSchema,
  type ExchangePreview,
  type MappingProblem,
} from '@/lib/exchange-schemas';
import { ExchangeStatePill, PackList } from './ExchangeUi';
import { MappingProblemsAlert } from './MappingEditor';
import {
  MappingFields,
  draftsToMappings,
  packsMissingTarget,
  useCheckFailures,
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
  const ts = useTranslations('console.exchange.state');
  const router = useRouter();
  const [domain, setDomain] = useState('');
  const [preview, setPreview] = useState<ExchangePreview | null>(null);
  const [packs, setPacks] = useState<string[]>([]);
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({});
  const [problems, setProblems] = useState<MappingProblem[] | null>(null);
  const [busy, setBusy] = useState<'check' | 'send' | null>(null);
  const [error, setError] = useState<string | null>(null);
  const { checkFailed, setCheckFailed, resetCheckFailures } = useCheckFailures();

  async function check() {
    setBusy('check');
    setError(null);
    setPreview(null);
    setPacks([]);
    setDrafts({});
    resetCheckFailures();
    setProblems(null);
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

  const hasPendingRequest =
    Boolean(preview?.connection.pendingRequestId) ||
    (preview?.connection.pendingPacks.length ?? 0) > 0;

  /** Why a pack cannot be asked for: already granted, or a request of ours to this exchange is pending. */
  const taken = (p: string): 'granted' | 'pending' | null => {
    if (preview?.connection.grantedPacks.includes(p)) return 'granted';
    // A pending request to the exchange refuses any new one, whatever packs it asks for.
    if (hasPendingRequest) return 'pending';
    return null;
  };

  /** The message for a connect the API refused because of packs already granted or pending. */
  function refusedText(r: { status: number; error: ConsoleError }): string | null {
    const code = r.error.code;
    if (code !== PACKS_ALREADY_GRANTED_CODE && code !== REQUEST_PENDING_CODE) return null;
    const names = refusedPacks(r).map(packLabel).join(', ');
    return t(code === PACKS_ALREADY_GRANTED_CODE ? 'error_granted' : 'error_pending', {
      packs: names,
    });
  }

  async function send() {
    if (!preview) return;
    const ticked = preview.schemaPacks.filter((p) => packs.includes(p) && !taken(p));
    setBusy('send');
    setError(null);
    setProblems(null);
    const r = await sendConsole(`${EXCHANGE_BFF}/exchanges`, 'POST', SentSchema, {
      domain: preview.id,
      schemaPacks: ticked,
      mappings: draftsToMappings(ticked, drafts),
    });
    setBusy(null);
    if (!r.ok) {
      const refused = mappingProblems(r);
      if (refused) setProblems(refused);
      else setError(refusedText(r) ?? exchangeErrorText(r, tc));
      return;
    }
    router.push(REQUESTS_HREF);
  }

  const active = preview?.status === ACTIVE;
  const ticked = preview ? preview.schemaPacks.filter((p) => packs.includes(p) && !taken(p)) : [];
  const connection = preview?.connection;
  const hasPending = hasPendingRequest;
  const askable = preview ? preview.schemaPacks.filter((p) => !taken(p)) : [];
  const missing = preview ? packsMissingTarget(ticked, drafts, preview.ownSchemas) : [];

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

          {connection && (connection.status !== 'none' || hasPending) ? (
            <ConsoleSection title={t('relationship')}>
              <div className="flex flex-col gap-3 text-[13.5px]">
                {connection.status !== 'none' ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="font-medium text-ink-800">
                      {t('already_connected', {
                        status: ts.has(connection.status)
                          ? ts(connection.status)
                          : connection.status,
                      })}
                    </p>
                    <PackList packs={connection.grantedPacks} />
                  </div>
                ) : null}
                {hasPending ? (
                  <div className="flex flex-col gap-1.5">
                    <p className="font-medium text-ink-800">
                      {t('request_pending')}{' '}
                      <Link href={REQUESTS_HREF} className="text-primary underline">
                        {t('see_requests')}
                      </Link>
                    </p>
                    <PackList packs={connection.pendingPacks} />
                  </div>
                ) : null}
              </div>
            </ConsoleSection>
          ) : null}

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
                        checked={taken(p) !== null || packs.includes(p)}
                        disabled={taken(p) !== null}
                        onChange={(e) =>
                          setPacks((prev) =>
                            e.target.checked ? [...prev, p] : prev.filter((x) => x !== p),
                          )
                        }
                      />
                      <span className="font-mono text-[12.5px]">{shortPack(p)}</span>
                      {taken(p) ? (
                        <span className="text-[12.5px] text-ink-500">
                          {t(taken(p) === 'granted' ? 'pack_granted' : 'pack_pending')}
                        </span>
                      ) : null}
                    </label>
                  </li>
                ))}
              </ul>
            )}
            {preview.schemaPacks.length > 0 && askable.length === 0 ? (
              <p className="mt-3 text-[13px] text-ink-500">{t('nothing_new')}</p>
            ) : null}
          </ConsoleSection>

          {ticked.length > 0 ? (
            <ConsoleSection title={t('mapping_heading')}>
              <MappingFields
                packs={ticked}
                ownSchemas={preview.ownSchemas}
                exchangeId={preview.id}
                value={drafts}
                onChange={(pack, next) => setDrafts((prev) => ({ ...prev, [pack]: next }))}
                onCheckFailed={setCheckFailed}
              />
            </ConsoleSection>
          ) : null}

          <div className="flex flex-col items-start gap-2">
            <Button
              disabled={
                busy !== null || !active || ticked.length === 0 || missing.length > 0 || checkFailed
              }
              onClick={() => void send()}
            >
              {busy === 'send' ? t('sending') : t('send')}
            </Button>
            {missing.length > 0 ? (
              <p className="text-[13px] text-ink-500">{t('needs_target')}</p>
            ) : null}
          </div>
        </>
      ) : null}

      {problems ? <MappingProblemsAlert problems={problems} /> : null}
      {error ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {error}
        </p>
      ) : null}
    </div>
  );
}
