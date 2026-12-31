'use client';

/**
 * The schema packs this exchange offers, as pills that each open a table of its
 * fields: title and key, type, whether it is required, whether it is held back
 * (private), allowed values, and format or pattern. Fields are grouped under
 * the schema's sections when it has them. A pack's schema is read when it is
 * first opened.
 */

import { useState } from 'react';
import { useTranslations } from 'next-intl';
import { getConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import { packLabel } from '@/lib/exchange-packs';
import { cn } from '@/lib/cn';
import { I } from '@/icons';
import { SchemaViewSchema, type SchemaField, type SchemaView } from '@/lib/exchange-schemas';

/** What is known of one pack: being read, readable, or why not. */
type PackState =
  { kind: 'loading' } | { kind: 'ready'; view: SchemaView } | { kind: 'error'; text: string };

/** The fields grouped for display: a titled group per section, then any field no section names. */
function groupFields(view: SchemaView): Array<{ title: string | null; fields: SchemaField[] }> {
  if (view.sections.length === 0) return [{ title: null, fields: view.fields }];
  const byName = new Map(view.fields.map((f) => [f.name, f]));
  const placed = new Set<string>();
  const groups: Array<{ title: string | null; fields: SchemaField[] }> = view.sections.map((s) => ({
    title: s.title,
    fields: s.fields.flatMap((name) => {
      const f = byName.get(name);
      if (!f) return [];
      placed.add(name);
      return [f];
    }),
  }));
  const rest = view.fields.filter((f) => !placed.has(f.name));
  return [
    ...groups.filter((g) => g.fields.length > 0),
    ...(rest.length > 0 ? [{ title: '', fields: rest }] : []),
  ];
}

/**
 * A pack's fields as a table.
 *
 * @param props.view - The pack's schema.
 */
export function SchemaTable({ view }: Readonly<{ view: SchemaView }>) {
  const t = useTranslations('console.exchange.self');
  if (view.fields.length === 0) {
    return <p className="px-5 py-4 text-[13.5px] text-ink-500">{t('schema_empty')}</p>;
  }
  return (
    <div className="overflow-x-auto">
      <table className="bd-table">
        <thead>
          <tr>
            <th>{t('col_field')}</th>
            <th>{t('col_type')}</th>
            <th>{t('col_required')}</th>
            <th>{t('col_private')}</th>
            <th>{t('col_values')}</th>
            <th>{t('col_format')}</th>
          </tr>
        </thead>
        {groupFields(view).map((g, gi) => (
          <tbody key={`${g.title ?? ''}-${gi}`}>
            {g.title === null ? null : (
              <tr>
                <th
                  colSpan={6}
                  scope="colgroup"
                  className="bg-(--bd-table-group-bg) px-3.5 py-2 text-left text-[11.5px] font-semibold uppercase tracking-[0.06em] text-ink-700"
                >
                  {g.title === '' ? t('section_other') : g.title}
                </th>
              </tr>
            )}
            {g.fields.map((f) => (
              <tr key={f.name}>
                <td className="bd-wrap">
                  {f.title ? (
                    <span className="block font-semibold text-ink-900">{f.title}</span>
                  ) : null}
                  <span className="block font-mono text-[12px] text-ink-500">{f.name}</span>
                  {f.description ? (
                    <span className="mt-0.5 block text-[12px] text-ink-500">{f.description}</span>
                  ) : null}
                </td>
                <td className="font-mono text-[12.5px]">{f.type ?? '—'}</td>
                <td>{f.required ? t('yes') : '—'}</td>
                <td>
                  {f.private ? (
                    <span className="inline-flex items-center rounded-full bg-amber-50 px-2 py-0.5 text-[11.5px] font-semibold text-amber-700">
                      {t('held_back')}
                    </span>
                  ) : (
                    '—'
                  )}
                </td>
                <td className="bd-wrap font-mono text-[12px]">
                  {f.enum && f.enum.length > 0 ? f.enum.map(String).join(', ') : '—'}
                </td>
                <td className="bd-wrap text-[12.5px]">
                  {f.format || f.pattern ? (
                    <>
                      {f.format ? <span className="block">{f.format}</span> : null}
                      {f.pattern ? (
                        <span className="block font-mono text-[12px] break-all">
                          {t('pattern', { pattern: f.pattern })}
                        </span>
                      ) : null}
                    </>
                  ) : (
                    '—'
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
    </div>
  );
}

/**
 * The packs as pills; choosing one opens its field table below, in place.
 * Choosing it again closes it. Only one is open at a time.
 *
 * @param props.packs - Pack URLs.
 */
export function SelfSchemas({ packs }: Readonly<{ packs: readonly string[] }>) {
  const t = useTranslations('console.exchange.self');
  const tc = useTranslations('console');
  const [openPack, setOpenPack] = useState<string | null>(null);
  const [state, setState] = useState<Record<string, PackState>>({});

  async function toggle(pack: string) {
    const opening = openPack !== pack;
    setOpenPack(opening ? pack : null);
    const known = state[pack]?.kind;
    if (!opening || known === 'ready' || known === 'loading') return;
    setState((prev) => ({ ...prev, [pack]: { kind: 'loading' } }));
    const r = await getConsole(
      `${EXCHANGE_BFF}/schemas?pack=${encodeURIComponent(pack)}`,
      SchemaViewSchema,
    );
    setState((prev) => ({
      ...prev,
      [pack]: r.ok
        ? { kind: 'ready', view: r.data }
        : { kind: 'error', text: exchangeErrorText(r, tc) },
    }));
  }

  const panelId = 'self-schema-panel';
  const s = openPack ? state[openPack] : undefined;
  return (
    <div>
      <ul className="flex flex-wrap gap-2">
        {packs.map((pack) => {
          const isOpen = openPack === pack;
          return (
            <li key={pack} className="max-w-full">
              <button
                type="button"
                title={pack}
                aria-expanded={isOpen}
                aria-controls={isOpen ? panelId : undefined}
                onClick={() => void toggle(pack)}
                className={cn(
                  'inline-flex max-w-full items-center gap-1.5 rounded-full border px-3 py-1.5 text-[12.5px] font-medium transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-primary',
                  isOpen
                    ? 'border-primary bg-primary text-white'
                    : 'border-(--bd-border) bg-(--bd-primary-50) text-ink-800 hover:border-primary',
                )}
              >
                <span className="truncate">{packLabel(pack)}</span>
                <I.chevD
                  size={14}
                  aria-hidden
                  className={cn('shrink-0 transition-transform', isOpen && 'rotate-180')}
                />
              </button>
            </li>
          );
        })}
      </ul>
      {openPack ? (
        <div
          id={panelId}
          className="mt-3 overflow-hidden rounded-[12px] border border-(--bd-border-soft)"
        >
          {s?.kind === 'ready' ? (
            <>
              <p className="px-4 pt-3 text-[13px] font-semibold text-ink-900">{s.view.title}</p>
              <SchemaTable view={s.view} />
            </>
          ) : null}
          {s?.kind === 'error' ? (
            <p role="alert" className="px-4 py-3 text-[13px] text-rose-700">
              {s.text}
            </p>
          ) : null}
          {s === undefined || s.kind === 'loading' ? (
            <p className="px-4 py-3 text-[13px] text-ink-500">{t('schema_loading')}</p>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}
