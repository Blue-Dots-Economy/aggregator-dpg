'use client';

/**
 * The data flow of one exchange: for each pack we copy, their pack, the mapping
 * file (View opens its text read-only) and our schema, and the editor for them. The editor reads our schemas from a fresh check of the
 * other exchange, and each saved mapping as text, when it opens, and saves
 * with one PUT.
 */

import { useState } from 'react';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { I } from '@/icons';
import { EmptyState } from '@/components/console/ConsoleUi';
import { getConsole, sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { mappingProblems } from '@/lib/exchange-mapping';
import { fileName, packLabel } from '@/lib/exchange-packs';
import {
  ExchangeMappingContentSchema,
  ExchangeMappingSchema,
  ExchangePreviewSchema,
  type ExchangeMapping,
  type MappingProblem,
} from '@/lib/exchange-schemas';
import { z } from 'zod';
import { MappingProblemsAlert } from './MappingEditor';
import { CopyButton } from './CopyButton';
import { PackPill } from './ExchangeUi';
import { MappingViewDialog, type MappingView } from './MappingViewDialog';
import {
  MappingFields,
  draftsToMappings,
  useCheckFailures,
  type MappingDraft,
} from './MappingFields';

const SavedSchema = z.object({ schemaMappings: z.array(ExchangeMappingSchema).nullish() });

/** The drafts that match the saved mappings, before their text is read. */
function draftsOf(mappings: readonly ExchangeMapping[]): Record<string, MappingDraft> {
  return Object.fromEntries(
    mappings.map((m) => [
      m.schemaPack,
      { mapTo: m.mapTo, content: '', ...(m.mapping ? { url: m.mapping } : {}) },
    ]),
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
  const [loading, setLoading] = useState<Record<string, boolean>>({});
  const [unread, setUnread] = useState<Record<string, boolean>>({});
  const [problems, setProblems] = useState<MappingProblem[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [viewing, setViewing] = useState<{ pack: string; state: MappingView } | null>(null);
  const { checkFailed, setCheckFailed, resetCheckFailures } = useCheckFailures();

  async function open() {
    const start = draftsOf(mappings);
    const withFile = packs.filter((p) => start[p]?.url);
    setEditing(true);
    setSaved(false);
    setError(null);
    setProblems(null);
    setUnread({});
    resetCheckFailures();
    setDrafts(start);
    setLoading(Object.fromEntries(withFile.map((p) => [p, true])));
    setBusy(true);
    const [schemas, ...texts] = await Promise.all([
      sendConsole(`${EXCHANGE_BFF}/preview`, 'POST', ExchangePreviewSchema, { domain: id }),
      ...withFile.map((p) =>
        getConsole(
          `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}/mapping?schemaPack=${encodeURIComponent(p)}`,
          ExchangeMappingContentSchema,
        ),
      ),
    ]);
    setBusy(false);
    setLoading({});
    const next = { ...start };
    const failed: Record<string, boolean> = {};
    withFile.forEach((p, i) => {
      const r = texts[i];
      const d = next[p];
      if (!r || !d) return;
      if (r.ok) next[p] = { ...d, content: r.data.content, loaded: r.data.content };
      else if (r.status === 404) next[p] = { mapTo: d.mapTo, content: '' };
      else {
        failed[p] = true;
        next[p] = { ...d, unread: true };
      }
    });
    setDrafts(next);
    setUnread(failed);
    if (!schemas.ok) {
      setError(exchangeErrorText(schemas, tc));
      return;
    }
    setOwnSchemas(schemas.data.ownSchemas);
  }

  async function view(pack: string) {
    setViewing({ pack, state: { kind: 'loading' } });
    const r = await getConsole(
      `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}/mapping?schemaPack=${encodeURIComponent(pack)}`,
      ExchangeMappingContentSchema,
    );
    setViewing((cur) =>
      cur?.pack === pack
        ? {
            pack,
            state: r.ok
              ? { kind: 'ready', mapping: r.data }
              : { kind: 'error', text: exchangeErrorText(r, tc) },
          }
        : cur,
    );
  }

  async function save() {
    setBusy(true);
    setError(null);
    setProblems(null);
    const r = await sendConsole(
      `${EXCHANGE_BFF}/exchanges/${encodeURIComponent(id)}/mappings`,
      'PUT',
      SavedSchema,
      { mappings: draftsToMappings(packs, drafts) },
    );
    setBusy(false);
    if (!r.ok) {
      const refused = mappingProblems(r);
      if (refused) setProblems(refused);
      else setError(exchangeErrorText(r, tc));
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
            exchangeId={id}
            value={drafts}
            loading={loading}
            unreadNotice={unread}
            onCheckFailed={setCheckFailed}
            onChange={(pack, next) => setDrafts((prev) => ({ ...prev, [pack]: next }))}
          />
        ) : null}
        {problems ? <MappingProblemsAlert problems={problems} /> : null}
        {error ? (
          <p role="alert" className="text-[13px] text-rose-700">
            {error}
          </p>
        ) : null}
        <div className="flex gap-2">
          <Button disabled={busy || ownSchemas === null || checkFailed} onClick={() => void save()}>
            {busy ? t('saving') : t('save')}
          </Button>
          <Button kind="ghost" disabled={busy} onClick={() => setEditing(false)}>
            {t('cancel')}
          </Button>
        </div>
      </div>
    );
  }

  const rows = flowRows(packs, mappings);
  return (
    <div className="flex flex-col gap-4">
      {rows.length === 0 ? (
        <EmptyState>{t('mappings_empty')}</EmptyState>
      ) : (
        <ul className="flex flex-col gap-3">
          {rows.map((r) => (
            <FlowRow
              key={r.pack}
              row={r}
              onView={() => void view(r.pack)}
              onEdit={() => void open()}
            />
          ))}
        </ul>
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
      {viewing ? (
        <MappingViewDialog
          title={t('view_title', { pack: packLabel(viewing.pack) })}
          view={viewing.state}
          onClose={() => setViewing(null)}
        />
      ) : null}
    </div>
  );
}

/** One pack we copy and the mapping it goes through, if it has one. */
interface Row {
  pack: string;
  mapping: ExchangeMapping | undefined;
}

/** A row per pack we copy, then one per saved mapping of a pack we no longer copy. */
function flowRows(packs: readonly string[], mappings: readonly ExchangeMapping[]): Row[] {
  const byPack = new Map(mappings.map((m) => [m.schemaPack, m]));
  const extra = mappings.filter((m) => !packs.includes(m.schemaPack));
  return [
    ...packs.map((pack) => ({ pack, mapping: byPack.get(pack) })),
    ...extra.map((m) => ({ pack: m.schemaPack, mapping: m })),
  ];
}

const ARROW = <I.arrowR size={16} className="shrink-0 text-ink-400" aria-hidden />;

/** Their pack, the mapping file, our schema, and View and Edit, in one card. */
function FlowRow({
  row,
  onView,
  onEdit,
}: Readonly<{ row: Row; onView: () => void; onEdit: () => void }>) {
  const t = useTranslations('console.exchange.flow');
  const { pack, mapping } = row;
  const url = mapping?.mapping;
  return (
    <li className="rounded-[12px] border border-(--bd-border-soft) p-4">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <PackPill pack={pack} />
        {ARROW}
        {mapping ? (
          <>
            {url ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 rounded-lg border border-dashed border-(--bd-border) px-2.5 py-1 text-[12.5px] text-ink-700">
                <I.link size={13} className="shrink-0 text-ink-400" aria-hidden />
                <span title={url} className="truncate font-mono">
                  {fileName(url)}
                </span>
                <CopyButton value={url} label={t('copy_link')} />
              </span>
            ) : (
              <span className="text-[12.5px] text-ink-500">{t('no_file')}</span>
            )}
            {ARROW}
            <PackPill pack={mapping.mapTo} />
          </>
        ) : (
          <span className="rounded-lg bg-ink-100 px-2.5 py-1 text-[12.5px] font-medium text-ink-600">
            {t('as_is')}
          </span>
        )}
        <span className="ml-auto flex gap-2">
          {url ? (
            <Button
              kind="soft"
              aria-label={t('view_label', { pack: packLabel(pack) })}
              onClick={onView}
            >
              {t('view')}
            </Button>
          ) : null}
          <Button
            kind="ghost"
            aria-label={t('edit_label', { pack: packLabel(pack) })}
            onClick={onEdit}
          >
            {t('edit')}
          </Button>
        </span>
      </div>
    </li>
  );
}
