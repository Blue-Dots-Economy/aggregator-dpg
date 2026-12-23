'use client';

/**
 * One row per pack of the other exchange: the schema of ours it lands in and
 * an optional https mapping file. Shared by Connect and the mappings editor.
 */

import { useTranslations } from 'next-intl';
import { shortPack } from '@/lib/exchange-packs';

/** What the user has chosen for one pack; empty `mapTo` means not mapped. */
export interface MappingDraft {
  mapTo: string;
  mapping: string;
}

export function MappingFields({
  packs,
  ownSchemas,
  value,
  onChange,
  invalidFile = {},
}: Readonly<{
  packs: readonly string[];
  ownSchemas: readonly string[];
  value: Readonly<Record<string, MappingDraft>>;
  onChange: (pack: string, next: MappingDraft) => void;
  /** Packs whose mapping file is not an https address. */
  invalidFile?: Readonly<Record<string, boolean>>;
}>) {
  const t = useTranslations('console.exchange.mapping');
  return (
    <ul className="flex flex-col gap-4">
      {packs.map((pack) => {
        const draft = value[pack] ?? { mapTo: '', mapping: '' };
        return (
          <li key={pack} className="grid gap-2 sm:grid-cols-2">
            <p
              title={pack}
              className="font-mono text-[12.5px] text-ink-700 break-all sm:col-span-2"
            >
              {shortPack(pack)}
            </p>
            <select
              className="bd-input"
              aria-label={t('schema_label', { pack: shortPack(pack) })}
              value={draft.mapTo}
              onChange={(e) => onChange(pack, { ...draft, mapTo: e.target.value })}
            >
              <option value="">{t('not_mapped')}</option>
              {ownSchemas.map((s) => (
                <option key={s} value={s} title={s}>
                  {shortPack(s)}
                </option>
              ))}
            </select>
            <div>
              <input
                type="url"
                className="bd-input"
                aria-label={t('file_label', { pack: shortPack(pack) })}
                aria-invalid={invalidFile[pack] === true}
                placeholder={t('file_placeholder')}
                value={draft.mapping}
                onChange={(e) => onChange(pack, { ...draft, mapping: e.target.value })}
              />
              {invalidFile[pack] ? (
                <p role="alert" className="mt-1 text-[12px] text-rose-700">
                  {t('file_invalid')}
                </p>
              ) : null}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

/** Whether a mapping file is empty or an https address. */
export function isHttpsOrEmpty(url: string): boolean {
  if (url.trim() === '') return true;
  try {
    return new URL(url.trim()).protocol === 'https:';
  } catch {
    return false;
  }
}

/**
 * The mappings to send: one per pack that has a schema chosen.
 *
 * @param packs - The packs in order.
 * @param value - The user's choices.
 * @returns Mapping objects, `mapping` only when a file was given.
 */
export function draftsToMappings(
  packs: readonly string[],
  value: Readonly<Record<string, MappingDraft>>,
): Array<{ schemaPack: string; mapTo: string; mapping?: string }> {
  return packs.flatMap((schemaPack) => {
    const d = value[schemaPack];
    if (!d || d.mapTo === '') return [];
    const file = d.mapping.trim();
    return [{ schemaPack, mapTo: d.mapTo, ...(file !== '' ? { mapping: file } : {}) }];
  });
}
