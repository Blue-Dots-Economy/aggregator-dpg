'use client';

/**
 * The VC config editor (network admin): name, description, the credential
 * provider fields when the instance has providers, and the attributes of the
 * schema version with an "Include" and a "Required" checkbox each.
 *
 * Creates a config, or changes one with only the changed fields and
 * `If-Match`. A copy starts from another config and creates a new one.
 */

import { useRef, useState, type SubmitEvent } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useTranslations } from 'next-intl';
import { z } from 'zod';
import {
  CONFIG_DESCRIPTION_MAX_LENGTH,
  CONFIG_NAME_MAX_LENGTH,
  MAX_CONFIG_ATTRIBUTES,
} from '@aggregator-dpg/network-config/verification-config';
import { ConsoleSection, DetailList } from '../ConsoleUi';
import { SettingsTag } from './SettingsTag';
import { FieldMessage, errorAriaProps } from '@/components/forms/useHandFieldErrors';
import { Button } from '@/components/ui/Button';
import { buttonClass } from '@/components/ui/button-class';
import { Input } from '@/components/ui/Input';
import { Label } from '@/components/ui/Label';
import { SelectField } from '@/components/ui/SelectField';
import { I } from '@/icons';
import { RESPONSE_SHAPE_CODE, sendConsole } from '@/lib/console-client';
import {
  ATTRIBUTE_COLUMN_REM,
  KNOWN_ATTRIBUTE_TYPES,
  type AttributeSection,
  type ProfileAttribute,
  type ProfileItemType,
} from '@/lib/profile-type-attributes';
import {
  VC_CONFIG_BFF_PATH,
  checkEditorState,
  createBody,
  editorStateOf,
  etagOf,
  hasNoIssues,
  mapFieldErrors,
  saveFailure,
  schemaKeysOf,
  updateBody,
  vcTabHref,
  type AllowedProviders,
  type ConfigEditorState,
  type ConfigField,
  type ConfigIssues,
  type SaveFailure,
  type VerificationConfig,
} from '@/lib/verification-configs';

/** The part of the saved record the editor checks. */
const SavedConfigSchema = z.object({ config_id: z.string() });

const NO_ISSUES: ConfigIssues = { fields: {}, rows: {}, form: [] };

/** The limits the error messages name. */
const LIMITS = {
  nameMax: CONFIG_NAME_MAX_LENGTH,
  descriptionMax: CONFIG_DESCRIPTION_MAX_LENGTH,
  attributesMax: MAX_CONFIG_ATTRIBUTES,
} as const;

const HEAD =
  'px-4 py-2.5 text-left text-[11.5px] font-bold uppercase tracking-wide text-ink-500 whitespace-nowrap';
const CELL = 'px-4 py-3 align-top text-[13.5px] text-ink-900';

/** Width in rem of the "Include" and "Required" columns: room for the heading and a checkbox. */
const CHECKBOX_COLUMN_REM = 7;

/**
 * The columns of every section's table with their widths in rem. All sections
 * use the same widths, so the columns line up down the page.
 */
const COLUMNS = [
  { key: 'attribute', rem: ATTRIBUTE_COLUMN_REM.attribute },
  { key: 'key', rem: ATTRIBUTE_COLUMN_REM.key },
  { key: 'type', rem: ATTRIBUTE_COLUMN_REM.type },
  { key: 'include', rem: CHECKBOX_COLUMN_REM },
  { key: 'required', rem: CHECKBOX_COLUMN_REM },
] as const;

const TOTAL_REM = COLUMNS.reduce((sum, column) => sum + column.rem, 0);

/** The fields a message can sit under, in form order. */
const FIELDS = ['name', 'description', 'provider', 'template', 'attributes'] as const;

/** The fields shown only when the instance has credential providers. */
const PROVIDER_FIELDS: ReadonlySet<ConfigField> = new Set(['provider', 'template']);

/** Id of a field's control. */
const controlId = (field: ConfigField) => `vc-${field}`;
/** Id of the message under a field. */
const messageId = (field: ConfigField) => `vc-${field}__error`;
/** Id of the message under an attribute row. */
const rowMessageId = (key: string) => `vc-attribute-${key}__error`;

/** What the editor needs. */
export interface VcConfigEditorProps {
  /** The profile type the config belongs to. */
  profileType: { id: string; label: string };
  /** The schema version the config belongs to, with its attributes. */
  itemType: ProfileItemType;
  /** `edit` changes `source`; `copy` starts a new config from it. */
  mode: 'create' | 'edit' | 'copy';
  /** The config to edit or copy; null for a new config. */
  source: VerificationConfig | null;
  /**
   * The credential provider keys the instance allows. Empty hides the provider
   * fields; a provider the source names is then shown as text with a note.
   * Null means the list could not be read: the fields are hidden and a notice
   * says so. In both cases the saved provider and template are not changed.
   */
  providers: AllowedProviders;
}

/** One section of the schema as a table with the two checkboxes per row. */
function SectionTable({
  section,
  attributes,
  rowMessage,
  onInclude,
  onRequired,
  onIncludeAll,
}: Readonly<{
  section: AttributeSection;
  attributes: ConfigEditorState['attributes'];
  rowMessage: (key: string) => string | undefined;
  onInclude: (key: string) => void;
  onRequired: (key: string) => void;
  onIncludeAll: (section: AttributeSection) => void;
}>) {
  const t = useTranslations('console.settings');
  const title = section.title ?? t('attributes.other_section');
  const included = section.attributes.filter((a) => Object.hasOwn(attributes, a.key)).length;
  const all = included === section.attributes.length;
  const typeText = (attribute: ProfileAttribute) => {
    const type = KNOWN_ATTRIBUTE_TYPES.includes(attribute.type) ? attribute.type : 'other';
    const name = t(`attributes.types.${type}`);
    return attribute.list ? t('attributes.list_of', { type: name }) : name;
  };
  return (
    <ConsoleSection
      flush
      title={
        <span className="inline-flex items-center gap-2">
          {title}
          <span className="text-[12.5px] font-semibold text-ink-500">
            {section.attributes.length}
          </span>
        </span>
      }
      action={
        <label className="flex items-center gap-2 text-[13px] font-medium text-ink-700">
          <input
            type="checkbox"
            checked={all}
            ref={(el) => {
              if (el) el.indeterminate = included > 0 && !all;
            }}
            onChange={() => onIncludeAll(section)}
            aria-label={t('vc_config.editor.include_all_label', { section: title })}
          />
          {t('vc_config.editor.include_all')}
        </label>
      }
    >
      <div className="overflow-x-auto">
        <table
          className="w-full table-fixed border-collapse"
          style={{ minWidth: `${TOTAL_REM}rem` }}
        >
          <colgroup>
            {COLUMNS.map((column) => (
              <col key={column.key} style={{ width: `${(column.rem / TOTAL_REM) * 100}%` }} />
            ))}
          </colgroup>
          <thead>
            <tr className="border-b border-(--bd-border-soft) bg-(--bd-bg)">
              <th scope="col" className={HEAD}>
                {t('attributes.columns.attribute')}
              </th>
              <th scope="col" className={HEAD}>
                {t('attributes.columns.key')}
              </th>
              <th scope="col" className={HEAD}>
                {t('attributes.columns.type')}
              </th>
              <th scope="col" className={HEAD}>
                {t('vc_config.editor.include')}
              </th>
              <th scope="col" className={HEAD}>
                {t('vc_config.editor.required')}
              </th>
            </tr>
          </thead>
          <tbody>
            {section.attributes.map((attribute) => {
              const isIncluded = Object.hasOwn(attributes, attribute.key);
              const message = rowMessage(attribute.key);
              const aria = errorAriaProps(rowMessageId(attribute.key), message);
              return (
                <tr
                  key={attribute.key}
                  className="border-b border-(--bd-border-soft) last:border-b-0"
                >
                  <td className={CELL}>
                    <div className="flex flex-wrap items-center gap-2 font-semibold">
                      {attribute.label}
                      {attribute.private ? (
                        <SettingsTag tone="amber">
                          <I.lock size={11} />
                          {t('attributes.private')}
                        </SettingsTag>
                      ) : null}
                    </div>
                    {attribute.description ? (
                      <p className="mt-0.5 text-[12.5px] text-ink-500">{attribute.description}</p>
                    ) : null}
                    <FieldMessage id={rowMessageId(attribute.key)} message={message} />
                  </td>
                  <td className={CELL}>
                    <code className="break-all text-[12.5px] text-ink-700">{attribute.key}</code>
                  </td>
                  <td className={CELL}>{typeText(attribute)}</td>
                  <td className={CELL}>
                    <input
                      type="checkbox"
                      checked={isIncluded}
                      onChange={() => onInclude(attribute.key)}
                      aria-label={t('vc_config.editor.include_label', {
                        attribute: attribute.label,
                      })}
                      {...aria}
                    />
                  </td>
                  <td className={CELL}>
                    <input
                      type="checkbox"
                      checked={attributes[attribute.key] === true}
                      disabled={!isIncluded}
                      onChange={() => onRequired(attribute.key)}
                      aria-label={t('vc_config.editor.required_label', {
                        attribute: attribute.label,
                      })}
                    />
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
    </ConsoleSection>
  );
}

/**
 * Renders the editor of one VC config.
 *
 * @param props - The scope, the mode, the source config and the allowed providers.
 */
export function VcConfigEditor({
  profileType,
  itemType,
  mode,
  source,
  providers,
}: Readonly<VcConfigEditorProps>) {
  const t = useTranslations('console');
  const router = useRouter();
  const schemaKeys = schemaKeysOf(itemType);
  const scope = { profileType: profileType.id, schemaVersion: itemType.itemType };
  const tabHref = vcTabHref(profileType.id, itemType.itemType);
  const editing = mode === 'edit' ? source : null;
  const allowed = providers ?? [];
  // The source's provider, when the instance's list was read and is empty.
  const unlistedProvider =
    providers !== null && providers.length === 0 ? (source?.credentialProvider ?? null) : null;
  const shownFields: ReadonlySet<ConfigField> = new Set(
    FIELDS.filter((field) => allowed.length > 0 || !PROVIDER_FIELDS.has(field)),
  );

  const [state, setState] = useState(() => editorStateOf(source, schemaKeys));
  // The saved provider is still chosen and the instance's list, which has others, lacks it.
  const keptProvider =
    Boolean(editing?.credentialProvider) &&
    allowed.length > 0 &&
    state.provider === editing?.credentialProvider &&
    !allowed.includes(state.provider);
  const [attempted, setAttempted] = useState(false);
  const [server, setServer] = useState<ConfigIssues>(NO_ISSUES);
  const [failure, setFailure] = useState<SaveFailure | null>(null);
  const [busy, setBusy] = useState(false);
  const formRef = useRef<HTMLFormElement>(null);
  // One key per distinct create body, so a repeated Save of the same body is not applied twice.
  const idempotency = useRef<{ body: string; key: string } | null>(null);

  // A newer config from the page (after a reload) replaces the editor's values.
  const [seenVersion, setSeenVersion] = useState(source?.version);
  if (source?.version !== seenVersion) {
    setSeenVersion(source?.version);
    setState(editorStateOf(source, schemaKeys));
    setAttempted(false);
    setServer(NO_ISSUES);
    setFailure(null);
  }

  const checked = attempted
    ? checkEditorState(scope, state, schemaKeys, providers, editing)
    : NO_ISSUES;
  const errorText = (key: string | undefined) =>
    key === undefined ? undefined : t(`settings.vc_config.errors.${key}`, LIMITS);
  const fieldMessage = (field: ConfigField) =>
    errorText(checked.fields[field] ?? server.fields[field]);
  const rowMessage = (key: string) => errorText(checked.rows[key] ?? server.rows[key]);
  const formMessage = failure ? t(failure.key) : errorText(checked.form[0] ?? server.form[0]);

  const includedCount = schemaKeys.filter((key) => Object.hasOwn(state.attributes, key)).length;
  const requiredCount = schemaKeys.filter((key) => state.attributes[key] === true).length;

  /** Applies an edit and drops the server's messages, which were about the values before it. */
  function change(next: (prev: ConfigEditorState) => ConfigEditorState) {
    setState(next);
    setServer(NO_ISSUES);
    setFailure(null);
  }

  function setAttributes(next: (prev: Record<string, boolean>) => Record<string, boolean>) {
    change((prev) => ({ ...prev, attributes: next({ ...prev.attributes }) }));
  }

  function toggleInclude(key: string) {
    setAttributes((attributes) => {
      if (Object.hasOwn(attributes, key)) delete attributes[key];
      else attributes[key] = false;
      return attributes;
    });
  }

  function toggleRequired(key: string) {
    setAttributes((attributes) =>
      Object.hasOwn(attributes, key) ? { ...attributes, [key]: !attributes[key] } : attributes,
    );
  }

  function toggleSection(section: AttributeSection) {
    setAttributes((attributes) => {
      const keys = section.attributes.map((a) => a.key);
      if (keys.every((key) => Object.hasOwn(attributes, key))) {
        for (const key of keys) delete attributes[key];
        return attributes;
      }
      return { ...Object.fromEntries(keys.map((key) => [key, false])), ...attributes };
    });
  }

  function focusFirstError() {
    requestAnimationFrame(() =>
      formRef.current?.querySelector<HTMLElement>('[aria-invalid="true"]')?.focus(),
    );
  }

  function leave() {
    router.push(tabHref);
    router.refresh();
  }

  /** The idempotency key of a create body; the same body gets the same key. */
  function idempotencyKeyOf(body: unknown): string {
    const text = JSON.stringify(body);
    if (idempotency.current?.body !== text) {
      idempotency.current = { body: text, key: crypto.randomUUID() };
    }
    return idempotency.current.key;
  }

  /** Sends the create or the update; null when an edit changed nothing. */
  function send() {
    if (!editing) {
      const body = createBody(scope, state, schemaKeys, providers);
      return {
        sent: body.attributes,
        request: sendConsole(`${VC_CONFIG_BFF_PATH}/create`, 'POST', SavedConfigSchema, body, {
          'Idempotency-Key': idempotencyKeyOf(body),
        }),
      };
    }
    const body = updateBody(editing, state, schemaKeys, providers);
    if (Object.keys(body).length === 0) return null;
    return {
      sent: body.attributes ?? [],
      request: sendConsole(
        `${VC_CONFIG_BFF_PATH}/update/${editing.id}`,
        'PATCH',
        SavedConfigSchema,
        body,
        { 'If-Match': etagOf(editing.version) },
      ),
    };
  }

  async function onSubmit(e: SubmitEvent<HTMLFormElement>) {
    e.preventDefault();
    setAttempted(true);
    setFailure(null);
    if (!hasNoIssues(checkEditorState(scope, state, schemaKeys, providers, editing))) {
      focusFirstError();
      return;
    }
    const call = send();
    if (!call) {
      leave();
      return;
    }
    setBusy(true);
    const r = await call.request;
    setBusy(false);
    if (r.ok) {
      leave();
      return;
    }
    // The change may have been saved: reload the page's copy.
    if (r.error.code === RESPONSE_SHAPE_CODE) router.refresh();
    const placed = mapFieldErrors(r.status === 400 ? (r.error.errors ?? []) : [], call.sent);
    setServer(placed);
    // A problem on a field the form does not show gets the general message, so none is dropped.
    const hidden = FIELDS.some((field) => placed.fields[field] && !shownFields.has(field));
    if (hasNoIssues(placed) || hidden) setFailure(saveFailure(r));
    if (!hasNoIssues(placed)) focusFirstError();
  }

  const providerOptions = [
    { value: '', label: t('settings.vc_config.editor.provider_none') },
    ...[...new Set([...allowed, ...(state.provider ? [state.provider] : [])])].map((key) => ({
      value: key,
      label: key,
    })),
  ];
  const attributesMessage = fieldMessage('attributes');

  return (
    <form
      ref={formRef}
      noValidate
      onSubmit={(e) => void onSubmit(e)}
      className="flex flex-col gap-4"
    >
      {mode === 'copy' && source ? (
        <p className="text-[13.5px] text-ink-700">
          {t('settings.vc_config.editor.copy_note', { name: source.name })}
        </p>
      ) : null}
      <ConsoleSection title={t('settings.vc_config.editor.details')}>
        <div className="grid gap-4 sm:grid-cols-2">
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={controlId('name')}>{t('settings.vc_config.fields.name')}</Label>
            <Input
              id={controlId('name')}
              value={state.name}
              maxLength={CONFIG_NAME_MAX_LENGTH}
              aria-required
              onChange={(e) => change((prev) => ({ ...prev, name: e.target.value }))}
              {...errorAriaProps(messageId('name'), fieldMessage('name'))}
            />
            <FieldMessage id={messageId('name')} message={fieldMessage('name')} />
          </div>
          <div className="flex flex-col gap-1.5 sm:col-span-2">
            <Label htmlFor={controlId('description')}>
              {t('settings.vc_config.fields.description')}
            </Label>
            <textarea
              id={controlId('description')}
              className="bd-input min-h-[90px] resize-y"
              value={state.description}
              maxLength={CONFIG_DESCRIPTION_MAX_LENGTH}
              onChange={(e) => change((prev) => ({ ...prev, description: e.target.value }))}
              {...errorAriaProps(messageId('description'), fieldMessage('description'))}
            />
            <FieldMessage id={messageId('description')} message={fieldMessage('description')} />
          </div>
          {providers === null ? (
            <p className="text-[13px] text-ink-500 sm:col-span-2">
              {t('settings.vc_config.editor.providers_unavailable')}
            </p>
          ) : null}
          {unlistedProvider ? (
            <div className="flex flex-col gap-2 sm:col-span-2">
              <DetailList
                items={[
                  { label: t('settings.vc_config.fields.provider'), value: unlistedProvider },
                  ...(source?.credentialTemplate
                    ? [
                        {
                          label: t('settings.vc_config.fields.template'),
                          value: source.credentialTemplate,
                        },
                      ]
                    : []),
                ]}
              />
              <p className="text-[13px] text-ink-500">
                {t(
                  editing
                    ? 'settings.vc_config.editor.provider_kept'
                    : 'settings.vc_config.editor.provider_not_copied',
                )}
              </p>
            </div>
          ) : null}
          {allowed.length > 0 ? (
            <>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={controlId('provider')}>
                  {t('settings.vc_config.fields.provider')}
                </Label>
                <SelectField
                  id={controlId('provider')}
                  value={state.provider}
                  options={providerOptions}
                  onChange={(provider) => change((prev) => ({ ...prev, provider }))}
                  {...errorAriaProps(messageId('provider'), fieldMessage('provider'))}
                />
                <FieldMessage id={messageId('provider')} message={fieldMessage('provider')} />
                {keptProvider ? (
                  <p className="text-[13px] text-ink-500">
                    {t('settings.vc_config.editor.provider_kept')}
                  </p>
                ) : null}
              </div>
              <div className="flex flex-col gap-1.5">
                <Label htmlFor={controlId('template')}>
                  {t('settings.vc_config.fields.template')}
                </Label>
                <Input
                  id={controlId('template')}
                  value={state.template}
                  onChange={(e) => change((prev) => ({ ...prev, template: e.target.value }))}
                  {...errorAriaProps(messageId('template'), fieldMessage('template'))}
                />
                <FieldMessage id={messageId('template')} message={fieldMessage('template')} />
              </div>
            </>
          ) : null}
        </div>
      </ConsoleSection>
      <div
        role="group"
        id={controlId('attributes')}
        tabIndex={-1}
        aria-labelledby="vc-attributes__title"
        className="flex flex-col gap-4"
        {...errorAriaProps(messageId('attributes'), attributesMessage)}
      >
        <div>
          <h2 id="vc-attributes__title" className="font-display text-[16px] font-bold text-ink-900">
            {t('settings.vc_config.editor.attributes')}
          </h2>
          <p aria-live="polite" className="text-[13.5px] text-ink-700">
            {t('settings.vc_config.editor.counts', {
              included: includedCount,
              total: schemaKeys.length,
              required: requiredCount,
            })}
          </p>
          <FieldMessage id={messageId('attributes')} message={attributesMessage} />
        </div>
        {itemType.sections.map((section, index) => (
          <SectionTable
            // A schema may repeat a section title, so the position is part of the key.
            key={`${index}:${section.title ?? ''}`}
            section={section}
            attributes={state.attributes}
            rowMessage={rowMessage}
            onInclude={toggleInclude}
            onRequired={toggleRequired}
            onIncludeAll={toggleSection}
          />
        ))}
      </div>
      {formMessage ? (
        <output className="block text-[13px] text-rose-600">{formMessage}</output>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={busy}>
          {t('settings.vc_config.editor.save')}
        </Button>
        {failure?.reload ? (
          <Button kind="soft" onClick={() => router.refresh()}>
            {t('settings.vc_config.reload')}
          </Button>
        ) : null}
        <Link href={tabHref} className={buttonClass('ghost')}>
          {t('settings.vc_config.editor.cancel')}
        </Link>
      </div>
    </form>
  );
}
