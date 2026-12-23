'use client';

/**
 * The mappings of one exchange (its pack, our schema, mapping file) and the
 * editor for them. The editor reads our schemas from a fresh check of the
 * other exchange when it opens, and saves with one PUT.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { EmptyState } from '@/components/console/ConsoleUi';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { shortPack } from '@/lib/exchange-packs';
import {
  ExchangeMappingSchema,
  ExchangePreviewSchema,
  type ExchangeMapping,
} from '@/lib/exchange-schemas';
import { z } from 'zod';
import {
  MappingFields,
  draftsToMappings,
  isHttpsOrEmpty,
  type MappingDraft,
} from './MappingFields';

const SavedSchema = z.object({ schemaMappings: z.array(ExchangeMappingSchema).nullish() });

/** The drafts that match the saved mappings. */
function draftsOf(mappings: readonly ExchangeMapping[]): Record<string, MappingDraft> {
  return Object.fromEntries(
    mappings.map((m) => [m.schemaPack, { mapTo: m.mapTo, mapping: m.mapping ?? '' }]),
  );
}

export function MappingsPanel({
  id,
  packs,
  mappings,
}: Readonly<{ id: string; packs: readonly string[]; mappings: readonly ExchangeMapping[] }>) {
  const t = useTranslations('console.exchange.detail');
  const tc = useTranslations('console');
  const router = useRouter();
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [ownSchemas, setOwnSchemas] = useState<string[] | null>(null);
  const [drafts, setDrafts] = useState<Record<string, MappingDraft>>({});
  const [invalid, setInvalid] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  async function open() {
    setEditing(true);
    setSaved(false);
    setError(null);
    setInvalid({});
    setDrafts(draftsOf(mappings));
    setBusy(true);
    const r = await sendConsole(`${EXCHANGE_BFF}/preview`, 'POST', ExchangePreviewSchema, {
      domain: id,
    });
    setBusy(false);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    setOwnSchemas(r.data.ownSchemas);
  }

  async function save() {
    const bad = Object.fromEntries(
      packs.map((p) => [p, !isHttpsOrEmpty(drafts[p]?.mapping ?? '')] as const),
    );
    setInvalid(bad);
    if (Object.values(bad).some(Boolean)) return;
    setBusy(true);
    setError(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}/mappings`,
      'PUT',
      SavedSchema,
      { mappings: draftsToMappings(packs, drafts) },
    );
    setBusy(false);
    if (!r.ok) {
      setError(exchangeErrorText(r, tc));
      return;
    }
    setEditing(false);
    setSaved(true);
    router.refresh();
  }

  if (editing) {
    return (
      <div className="flex flex-col gap-4">
        {ownSchemas === null && !error ? (
          <p className="text-[13.5px] text-ink-500">{t('mappings_loading')}</p>
        ) : null}
        {ownSchemas !== null ? (
          <MappingFields
            packs={packs}
            ownSchemas={ownSchemas}
            value={drafts}
            invalidFile={invalid}
            onChange={(pack, next) => setDrafts((prev) => ({ ...prev, [pack]: next }))}
          />
        ) : null}
        {error ? (
          <p role="alert" className="text-[13px] text-rose-700">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={busy || ownSchemas === null} onClick={() => void save()}>
            {busy ? t('saving') : t('save')}
          </Button>
          <Button kind="ghost" disabled={busy} onClick={() => setEditing(false)}>
            {t('cancel')}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-4">
      {mappings.length === 0 ? (
        <EmptyState>{t('mappings_empty')}</EmptyState>
      ) : (
        <table className="bd-table">
          <thead>
            <tr>
              <th>{t('col_pack')}</th>
              <th>{t('col_schema')}</th>
              <th>{t('col_file')}</th>
            </tr>
          </thead>
          <tbody>
            {mappings.map((m) => (
              <tr key={m.schemaPack}>
                <td title={m.schemaPack} className="font-mono text-[12.5px]">
                  {shortPack(m.schemaPack)}
                </td>
                <td title={m.mapTo} className="font-mono text-[12.5px]">
                  {shortPack(m.mapTo)}
                </td>
                <td className="break-all text-[12.5px]">{m.mapping ?? ''}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {saved ? (
        <p role="status" className="text-[13px] text-emerald-700">
          {t('mappings_saved')}
        </p>
      ) : null}
      {packs.length > 0 ? (
        <div>
          <Button kind="ghost" onClick={() => void open()}>
            {t('change_mappings')}
          </Button>
        </div>
      ) : null}
    </div>
  );
}
