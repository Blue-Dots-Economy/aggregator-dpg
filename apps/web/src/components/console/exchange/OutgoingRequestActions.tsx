'use client';

/**
 * What the sender can do with its own pending request: Edit mappings (the
 * mapping editor for the request's packs, saved with one PUT; the other
 * exchange never sees them) and Withdraw (asks first; the other exchange is
 * told and can no longer approve it).
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { ConfirmDialog } from '@/components/ui/ConfirmDialog';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { NOT_PENDING_CODE, mappingProblems } from '@/lib/exchange-mapping';
import {
  ExchangePreviewSchema,
  ExchangeRequestSchema,
  type ExchangeRequest,
  type MappingProblem,
} from '@/lib/exchange-schemas';
import { MappingProblemsAlert } from './MappingEditor';
import {
  MappingFields,
  draftsToMappings,
  packsMissingTarget,
  type MappingDraft,
} from './MappingFields';

/**
 * The drafts that match the mappings stored on the request. Their text is not
 * read back, so a saved mapping is kept unless new text is typed.
 */
function draftsOf(request: ExchangeRequest): Record<string, MappingDraft> {
  return Object.fromEntries(
    request.mappings.map((m) => [
      m.schemaPack,
      {
        mapTo: m.mapTo,
        content: '',
        ...(m.mapping ? { url: m.mapping, unread: true } : {}),
      },
    ]),
  );
}

export function OutgoingRequestActions({ request }: Readonly<{ request: ExchangeRequest }>) {
  const t = useTranslations('console.exchange.requests');
  const tc = useTranslations('console');
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [ownSchemas, setOwnSchemas] = useState<string[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({});
  const [confirmWithdraw, setConfirmWithdraw] = useState(false);
  const [busy, setBusy] = useState(false);
  const [problems, setProblems] = useState<MappingProblem[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  /** The message for a failed call; a request that is no longer pending says so. */
  function failure(r: Parameters<typeof exchangeErrorText>[0]): string {
    return r.error.code === NOT_PENDING_CODE ? t('not_pending') : exchangeErrorText(r, tc);
  }

  async function openEditor() {
    setEditing(true);
    setError(null);
    setProblems(null);
    setOwnSchemas(null);
    setDrafts(draftsOf(request));
    setBusy(true);
    const r = await sendConsole(`${EXCHANGE_BFF}/preview`, 'POST', ExchangePreviewSchema, {
      domain: request.peer,
    });
    setBusy(false);
    if (!r.ok) {
      setError(failure(r));
      return;
    }
    setOwnSchemas(r.data.ownSchemas);
  }

  async function save() {
    setBusy(true);
    setError(null);
    setProblems(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/requests/${request.requestId}/mappings`,
      'PUT',
      ExchangeRequestSchema,
      { mappings: draftsToMappings(request.schemaPacks, drafts) },
    );
    setBusy(false);
    if (!r.ok) {
      const refused = mappingProblems(r);
      if (refused) setProblems(refused);
      else setError(failure(r));
      return;
    }
    setEditing(false);
    router.refresh();
  }

  async function withdraw() {
    setBusy(true);
    setError(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/requests/${request.requestId}/withdraw`,
      'POST',
      ExchangeRequestSchema,
      {},
    );
    setBusy(false);
    setConfirmWithdraw(false);
    if (!r.ok) {
      setError(failure(r));
      return;
    }
    router.refresh();
  }

  const missing =
    ownSchemas === null ? [] : packsMissingTarget(request.schemaPacks, drafts, ownSchemas);

  return (
    <div className="flex flex-col gap-3">
      {editing ? (
        <div className="flex flex-col gap-4 rounded-[12px] border border-(--bd-border-soft) p-4">
          <p className="text-[13px] text-ink-500">{t('edit_note')}</p>
          {ownSchemas === null && !error ? (
            <p className="text-[13.5px] text-ink-500">{t('edit_loading')}</p>
          ) : null}
          {ownSchemas !== null ? (
            <MappingFields
              packs={request.schemaPacks}
              ownSchemas={ownSchemas}
              exchangeId={request.peer}
              value={drafts}
              onChange={(pack, next) => setDrafts((prev) => ({ ...prev, [pack]: next }))}
            />
          ) : null}
          {problems ? <MappingProblemsAlert problems={problems} /> : null}
          <div className="flex gap-2">
            <Button
              disabled={busy || ownSchemas === null || missing.length > 0}
              onClick={() => void save()}
            >
              {busy ? t('saving') : t('save_mappings')}
            </Button>
            <Button kind="ghost" disabled={busy} onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
          </div>
          {missing.length > 0 ? (
            <p className="text-[13px] text-ink-500">{t('needs_target')}</p>
          ) : null}
        </div>
      ) : (
        <div className="flex flex-wrap gap-2">
          <Button
            kind="ghost"
            disabled={busy}
            aria-label={t('edit_named', { name: request.peer })}
            onClick={() => void openEditor()}
          >
            {t('edit_mappings')}
          </Button>
          <Button
            kind="danger"
            disabled={busy}
            aria-label={t('withdraw_named', { name: request.peer })}
            onClick={() => setConfirmWithdraw(true)}
          >
            {t('withdraw')}
          </Button>
        </div>
      )}
      {error ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {error}
        </p>
      ) : null}
      <ConfirmDialog
        open={confirmWithdraw}
        title={t('withdraw_title')}
        body={t('withdraw_body', { name: request.peer })}
        confirmLabel={t('withdraw')}
        cancelLabel={t('cancel')}
        danger
        busy={busy}
        onConfirm={() => void withdraw()}
        onCancel={() => setConfirmWithdraw(false)}
      />
    </div>
  );
}
