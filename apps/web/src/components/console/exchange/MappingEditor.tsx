'use client';

/**
 * Editor for the mapping of one pack: a monospace text area (JSON or YAML,
 * detected from the text), a Format button for JSON and Check. With `showTest`,
 * also a test on one record: a live record of the other exchange, or one the
 * Operator pastes in "Test with your own record". When no live record is
 * available, that box opens and says so. The console does not show the test.
 */

import { useEffect, useRef, useState } from 'react';
import { useTranslations } from 'next-intl';
import { Button } from '@/components/ui/Button';
import { sendConsole } from '@/lib/console-client';
import { EXCHANGE_BFF, exchangeErrorText } from '@/lib/exchange-client';
import {
  NO_SAMPLE_CODE,
  detectMappingFormat,
  formatJson,
  mappingProblems,
  parseSample,
  showRecord,
} from '@/lib/exchange-mapping';
import { shortPack } from '@/lib/exchange-packs';
import {
  MappingCheckSchema,
  MappingTestSchema,
  type MappingCheck,
  type MappingProblem,
  type MappingTest,
} from '@/lib/exchange-schemas';

const BOX = 'rounded-[10px] border border-(--bd-border) bg-(--bd-table-head-bg) p-3';

/**
 * The problems of a mapping, one per line, with its line number when known.
 *
 * @param props.problems - What the Adapter found.
 */
export function MappingProblems({ problems }: Readonly<{ problems: readonly MappingProblem[] }>) {
  const t = useTranslations('console.exchange.mapping');
  return (
    <ul className="flex flex-col gap-1 text-[13px] text-rose-700">
      {problems.map((p, i) => (
        <li key={`${p.line ?? 0}-${i}`} className="font-mono text-[12.5px]">
          {p.line === undefined
            ? p.message
            : t('problem_line', { line: p.line, message: p.message })}
        </li>
      ))}
    </ul>
  );
}

/**
 * The problems of a refused mapping as an alert, under a heading.
 *
 * @param props.problems - What the Adapter found.
 */
export function MappingProblemsAlert({
  problems,
}: Readonly<{ problems: readonly MappingProblem[] }>) {
  const t = useTranslations('console.exchange.mapping');
  return (
    <div role="alert" className="flex flex-col gap-1">
      <p className="text-[13px] font-medium text-rose-700">{t('check_failed')}</p>
      <MappingProblems problems={problems} />
    </div>
  );
}

/** What the last Check found, or why it could not run. */
type CheckState =
  | { kind: 'ok'; format: string | undefined }
  | { kind: 'problems'; problems: MappingProblem[] }
  | { kind: 'error'; text: string };

/** What the last test found, or why it could not run. */
type TestState =
  | { kind: 'done'; result: MappingTest }
  | { kind: 'problems'; problems: MappingProblem[] }
  | { kind: 'error'; text: string };

export function MappingEditor({
  pack,
  exchangeId,
  mapTo,
  value,
  onChange,
  onCheckFailed,
  showTest = false,
}: Readonly<{
  /** The other exchange's pack this mapping reads. */
  pack: string;
  /** The other exchange; the test reads a record from it. */
  exchangeId: string;
  /** Our schema the mapping writes; the test needs it. */
  mapTo: string;
  value: string;
  onChange: (next: string) => void;
  /**
   * Told whether the last Check reported errors. It stays true while the text
   * is edited, until a Check comes back clean or the text is emptied, so the
   * parent can hold back Send or Save.
   */
  onCheckFailed?: ((failed: boolean) => void) | undefined;
  /** Offers the test on a live or pasted record. Off by default. */
  showTest?: boolean;
}>) {
  const t = useTranslations('console.exchange.mapping');
  const tc = useTranslations('console');
  const name = shortPack(pack);
  const [busy, setBusy] = useState<'check' | 'test' | null>(null);
  const [formatError, setFormatError] = useState<string | null>(null);
  const [check, setCheck] = useState<CheckState | null>(null);
  const [test, setTest] = useState<TestState | null>(null);
  const [needSample, setNeedSample] = useState(false);
  const [sample, setSample] = useState('');
  const [sampleInvalid, setSampleInvalid] = useState(false);
  const [checkFailed, setCheckFailed] = useState(false);
  const notify = useRef(onCheckFailed);
  notify.current = onCheckFailed;
  useEffect(() => {
    notify.current?.(checkFailed);
  }, [checkFailed]);
  useEffect(() => () => notify.current?.(false), []);

  const format = detectMappingFormat(value);
  const blank = value.trim() === '';

  function edit(next: string) {
    setFormatError(null);
    setCheck(null);
    setTest(null);
    if (next.trim() === '') setCheckFailed(false);
    onChange(next);
  }

  function reformat() {
    const r = formatJson(value);
    if (r.ok) edit(r.text);
    else setFormatError(r.message);
  }

  async function runCheck() {
    setBusy('check');
    setCheck(null);
    const r = await sendConsole(`${EXCHANGE_BFF}/mappings/check`, 'POST', MappingCheckSchema, {
      content: value,
    });
    setBusy(null);
    if (!r.ok) {
      setCheck({ kind: 'error', text: exchangeErrorText(r, tc) });
      return;
    }
    setCheck(toCheckState(r.data));
    setCheckFailed(!r.data.valid);
  }

  /** Runs the test on a live record, or on the pasted one when `own` is set. */
  async function runTest(own = false) {
    let body: Record<string, unknown> = { exchangeId, schemaPack: pack, mapTo, content: value };
    if (own) {
      const parsed = parseSample(sample);
      setSampleInvalid(!parsed.ok);
      if (!parsed.ok) return;
      body = { ...body, sample: parsed.record };
    }
    setBusy('test');
    setTest(null);
    const r = await sendConsole(`${EXCHANGE_BFF}/mappings/test`, 'POST', MappingTestSchema, body);
    setBusy(null);
    if (r.ok) {
      setNeedSample(false);
      setTest({ kind: 'done', result: r.data });
      return;
    }
    if (r.error.code === NO_SAMPLE_CODE) {
      setNeedSample(true);
      return;
    }
    const problems = mappingProblems(r);
    setTest(
      problems ? { kind: 'problems', problems } : { kind: 'error', text: exchangeErrorText(r, tc) },
    );
  }

  return (
    <div className="flex flex-col gap-2 sm:col-span-2">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <span className="text-[12px] font-semibold uppercase tracking-[0.06em] text-(--bd-fg-muted)">
          {t('editor_title')}
          {format ? (
            <span data-testid="mapping-format" className="ml-2 font-mono normal-case">
              {t(format === 'json' ? 'format_json' : 'format_yaml')}
            </span>
          ) : null}
        </span>
        <div className="flex flex-wrap gap-2">
          {format === 'json' ? (
            <Button kind="ghost" aria-label={t('format_label', { pack: name })} onClick={reformat}>
              {t('format_button')}
            </Button>
          ) : null}
          <Button
            kind="ghost"
            aria-label={t('check_label', { pack: name })}
            disabled={blank || busy !== null}
            onClick={() => void runCheck()}
          >
            {busy === 'check' ? t('checking') : t('check')}
          </Button>
          {showTest ? (
            <Button
              kind="ghost"
              aria-label={t('test_label', { pack: name })}
              disabled={blank || mapTo === '' || busy !== null}
              onClick={() => void runTest()}
            >
              {busy === 'test' ? t('testing') : t('test')}
            </Button>
          ) : null}
        </div>
      </div>
      <textarea
        className="bd-input min-h-[180px] font-mono text-[12.5px] leading-relaxed"
        aria-label={t('editor_label', { pack: name })}
        spellCheck={false}
        autoCapitalize="off"
        autoCorrect="off"
        rows={10}
        value={value}
        onChange={(e) => edit(e.target.value)}
      />
      <p className="text-[12px] text-ink-500">{t('editor_hint')}</p>
      {showTest && mapTo === '' && !blank ? (
        <p className="text-[12px] text-ink-500">{t('test_needs_schema')}</p>
      ) : null}

      {formatError ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {t('format_failed', { message: formatError })}
        </p>
      ) : null}

      {check?.kind === 'ok' ? (
        <output className="block text-[13px] text-emerald-700">
          {check.format
            ? t('check_ok_format', { format: check.format.toUpperCase() })
            : t('check_ok')}
        </output>
      ) : null}
      {check?.kind === 'problems' ? <MappingProblemsAlert problems={check.problems} /> : null}
      {checkFailed && check === null ? (
        <p role="note" className="text-[13px] text-ink-500">
          {t('check_again')}
        </p>
      ) : null}
      {check?.kind === 'error' ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {check.text}
        </p>
      ) : null}

      {showTest ? (
        <details
          className="rounded-[10px] border border-(--bd-border) p-3"
          open={needSample || undefined}
        >
          <summary className="cursor-pointer text-[13px] font-medium text-ink-800">
            {t('sample_section')}
          </summary>
          <div className="mt-2 flex flex-col gap-2">
            {needSample ? (
              <p role="note" className="text-[13px] text-ink-700">
                {t('sample_heading')}
              </p>
            ) : null}
            <p className="text-[12px] text-ink-500">{t('sample_hint')}</p>
            <textarea
              className="bd-input min-h-[120px] font-mono text-[12.5px]"
              aria-label={t('sample_label', { pack: name })}
              aria-invalid={sampleInvalid}
              spellCheck={false}
              rows={6}
              value={sample}
              onChange={(e) => {
                setSample(e.target.value);
                setSampleInvalid(false);
              }}
            />
            {sampleInvalid ? (
              <p role="alert" className="text-[13px] text-rose-700">
                {t('sample_invalid')}
              </p>
            ) : null}
            <div>
              <Button
                kind="ghost"
                aria-label={t('sample_run_label', { pack: name })}
                disabled={blank || mapTo === '' || busy !== null || sample.trim() === ''}
                onClick={() => void runTest(true)}
              >
                {t('sample_run')}
              </Button>
            </div>
          </div>
        </details>
      ) : null}

      {test?.kind === 'done' ? <TestResult result={test.result} /> : null}
      {test?.kind === 'problems' ? <MappingProblemsAlert problems={test.problems} /> : null}
      {test?.kind === 'error' ? (
        <p role="alert" className="text-[13px] text-rose-700">
          {test.text}
        </p>
      ) : null}
    </div>
  );
}

/** A check's answer as what the editor shows. */
function toCheckState(c: MappingCheck): CheckState {
  return c.valid ? { kind: 'ok', format: c.format } : { kind: 'problems', problems: c.errors };
}

/**
 * The result of a test: where the record came from, the record and its
 * conversion side by side, and what our schema finds wrong with the conversion.
 */
function TestResult({ result }: Readonly<{ result: MappingTest }>) {
  const t = useTranslations('console.exchange.mapping');
  return (
    <div className="flex flex-col gap-2" data-testid="mapping-test-result">
      <p className="text-[13px] text-ink-700">
        {result.source === 'live' ? t('test_source_live') : t('test_source_sample')}
      </p>
      <div className="grid gap-3 sm:grid-cols-2">
        <div className="min-w-0">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-(--bd-fg-muted)">
            {t('test_input')}
          </p>
          <pre className={`${BOX} max-h-72 overflow-auto font-mono text-[12px]`}>
            {showRecord(result.input)}
          </pre>
        </div>
        <div className="min-w-0">
          <p className="mb-1 text-[11px] font-semibold uppercase tracking-[0.06em] text-(--bd-fg-muted)">
            {t('test_output')}
          </p>
          <pre className={`${BOX} max-h-72 overflow-auto font-mono text-[12px]`}>
            {result.output === null || result.output === undefined
              ? t('test_no_output')
              : showRecord(result.output)}
          </pre>
        </div>
      </div>
      {result.errors.length === 0 ? (
        <output className="block text-[13px] text-emerald-700">{t('test_no_errors')}</output>
      ) : (
        <div role="alert" className="flex flex-col gap-1">
          <p className="text-[13px] font-medium text-rose-700">{t('test_errors')}</p>
          <ul className="flex flex-col gap-1 text-[13px] text-rose-700">
            {result.errors.map((e, i) => (
              <li key={`${e.field ?? ''}-${i}`} className="font-mono text-[12.5px]">
                {e.field === undefined
                  ? e.message
                  : t('test_error_field', { field: e.field, message: e.message })}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
