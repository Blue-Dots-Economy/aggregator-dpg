'use client';

/**
 * One block per pack of the other exchange: the schema of ours it lands in and
 * an editor for the mapping. Shared by Connect and the mappings editor.
 */

import { useCallback, useState } from 'react';
import { useTranslations } from 'next-intl';
import { sameSchemaHere, shortPack } from '@/lib/exchange-packs';
import { MappingEditor } from './MappingEditor';

/** `mapTo` of a pack with no schema chosen yet (not even "Not mapped"). */
export const CHOOSE = '__choose__';

/** What the user has chosen for one pack; empty `mapTo` means not mapped, {@link CHOOSE} nothing chosen yet. */
export interface MappingDraft {
  mapTo: string;
  /** The mapping text in the editor. */
  content: string;
  /** The mapping text as read from the exchange; text left unchanged is not saved again. */
  loaded?: string;
  /** The URL of the saved mapping. */
  url?: string;
  /** The saved mapping could not be read, so it is kept unless new text is typed. */
  unread?: boolean;
}

/**
 * What a pack shows before the user touches it: "Not mapped" when we have the
 * same schema, else nothing chosen.
 *
 * @param pack - The other exchange's pack.
 * @param value - The user's choices so far.
 * @param ownSchemas - Our schemas.
 * @returns The draft in effect.
 */
export function effectiveDraft(
  pack: string,
  value: Readonly<Record<string, MappingDraft>>,
  ownSchemas: readonly string[],
): MappingDraft {
  return (
    value[pack] ?? {
      mapTo: sameSchemaHere(pack, ownSchemas) === undefined ? CHOOSE : '',
      content: '',
    }
  );
}

/**
 * The packs that still need a schema of ours: no same schema here and none chosen.
 *
 * @param packs - The packs to send.
 * @param value - The user's choices.
 * @param ownSchemas - Our schemas.
 * @returns The packs with no target.
 */
export function packsMissingTarget(
  packs: readonly string[],
  value: Readonly<Record<string, MappingDraft>>,
  ownSchemas: readonly string[],
): string[] {
  return packs.filter((p) => effectiveDraft(p, value, ownSchemas).mapTo === CHOOSE);
}

/**
 * Which packs' mapping text last failed its Check. Wire `setCheckFailed` to
 * `MappingFields` and disable Send or Save while `checkFailed` is true.
 *
 * @returns Whether any pack failed, the setter, and a reset for when an editor opens.
 */
export function useCheckFailures() {
  const [failed, setFailed] = useState<Record<string, boolean>>({});
  const setCheckFailed = useCallback(
    (pack: string, value: boolean) =>
      setFailed((prev) => (!!prev[pack] === value ? prev : { ...prev, [pack]: value })),
    [],
  );
  const resetCheckFailures = useCallback(() => setFailed({}), []);
  return {
    checkFailed: Object.values(failed).some(Boolean),
    setCheckFailed,
    resetCheckFailures,
  };
}

export function MappingFields({
  packs,
  ownSchemas,
  exchangeId,
  value,
  onChange,
  onCheckFailed,
  loading = {},
  unreadNotice = {},
}: Readonly<{
  packs: readonly string[];
  ownSchemas: readonly string[];
  /** The other exchange; the editor's test reads a record from it. */
  exchangeId: string;
  value: Readonly<Record<string, MappingDraft>>;
  onChange: (pack: string, next: MappingDraft) => void;
  /** Told when a pack's last Check reported errors, or no longer does. */
  onCheckFailed?: (pack: string, failed: boolean) => void;
  /** Packs whose saved mapping is still being read. */
  loading?: Readonly<Record<string, boolean>>;
  /** Packs whose saved mapping could not be read. */
  unreadNotice?: Readonly<Record<string, boolean>>;
}>) {
  const t = useTranslations('console.exchange.mapping');
  return (
    <ul className="flex flex-col gap-6">
      {packs.map((pack) => {
        const draft = effectiveDraft(pack, value, ownSchemas);
        const same = sameSchemaHere(pack, ownSchemas) !== undefined;
        const mapped = draft.mapTo !== '' && draft.mapTo !== CHOOSE;
        return (
          <li key={pack} className="grid gap-2 sm:grid-cols-2">
            <p
              title={pack}
              className="font-mono text-[12.5px] text-ink-700 break-all sm:col-span-2"
            >
              {shortPack(pack)}
            </p>
            <select
              className="bd-input sm:col-span-2"
              aria-label={t('schema_label', { pack: shortPack(pack) })}
              value={draft.mapTo}
              onChange={(e) => onChange(pack, { ...draft, mapTo: e.target.value })}
            >
              {draft.mapTo === CHOOSE ? (
                <option value={CHOOSE} disabled>
                  {t('choose')}
                </option>
              ) : null}
              {same ? <option value="">{t('not_mapped')}</option> : null}
              {ownSchemas.map((s) => (
                <option key={s} value={s} title={s}>
                  {shortPack(s)}
                </option>
              ))}
            </select>
            {same && draft.mapTo === '' ? (
              <p className="text-[13px] text-ink-500 sm:col-span-2">{t('same_schema')}</p>
            ) : null}
            {same ? null : (
              <p className="text-[13px] text-ink-500 sm:col-span-2">{t('no_match')}</p>
            )}
            {mapped && loading[pack] ? (
              <p className="text-[13px] text-ink-500 sm:col-span-2">{t('loading')}</p>
            ) : null}
            {mapped && !loading[pack] ? (
              <>
                {unreadNotice[pack] ? (
                  <p role="alert" className="text-[13px] text-rose-700 sm:col-span-2">
                    {t('unread', { pack: shortPack(pack) })}
                  </p>
                ) : null}
                <MappingEditor
                  pack={pack}
                  exchangeId={exchangeId}
                  mapTo={draft.mapTo}
                  value={draft.content}
                  onChange={(content) => onChange(pack, { ...draft, content })}
                  onCheckFailed={
                    onCheckFailed ? (failed) => onCheckFailed(pack, failed) : undefined
                  }
                />
              </>
            ) : null}
          </li>
        );
      })}
    </ul>
  );
}

/** One mapping as sent: our schema, and the mapping as text (`content`) or as its saved address (`mapping`). */
export interface MappingToSend {
  schemaPack: string;
  mapTo: string;
  mapping?: string;
  content?: string;
}

/**
 * The mappings to send: one per pack that has a schema chosen.
 *
 * Typed or changed text goes as `content`. Text left as it was read goes back
 * as its saved address, so no new copy is saved. When the saved mapping could
 * not be read and nothing was typed, its address is kept.
 *
 * @param packs - The packs in order.
 * @param value - The user's choices.
 * @returns Mapping objects.
 */
export function draftsToMappings(
  packs: readonly string[],
  value: Readonly<Record<string, MappingDraft>>,
): MappingToSend[] {
  return packs.flatMap((schemaPack) => {
    const d = value[schemaPack];
    if (!d || d.mapTo === '' || d.mapTo === CHOOSE) return [];
    const base = { schemaPack, mapTo: d.mapTo };
    if (d.content.trim() !== '') {
      return d.url && d.loaded === d.content
        ? [{ ...base, mapping: d.url }]
        : [{ ...base, content: d.content }];
    }
    return d.unread && d.url ? [{ ...base, mapping: d.url }] : [base];
  });
}
