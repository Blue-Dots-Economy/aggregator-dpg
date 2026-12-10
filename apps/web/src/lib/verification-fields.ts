/**
 * Display helpers for profile fields on the verify popup (web app).
 *
 * @module apps/web/src/lib/verification-fields
 */

/** Field titles from the item schema, keyed by field. */
export type FieldLabels = Readonly<Record<string, string>>;

/**
 * Names a field by its schema title, else turns its key into words.
 *
 * @param field - The field key, such as `alternate_phone`.
 * @param labels - The domain's field titles, when known.
 * @returns The title, or a label such as "Alternate phone".
 */
export function fieldLabel(field: string, labels?: FieldLabels): string {
  const title = labels?.[field];
  if (title) return title;
  const words = field.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : field;
}

/** Joins the labels of several fields for one line of text. */
export function fieldLabelList(fields: readonly string[], labels?: FieldLabels): string {
  return fields.map((field) => fieldLabel(field, labels)).join(', ');
}

/**
 * Formats a stored profile value as one line of text.
 *
 * Lists are joined with commas; an object shows its own values; an empty value shows a dash.
 */
export function formatFieldValue(value: unknown): string {
  if (value === null || value === undefined || value === '') return '—';
  if (Array.isArray(value)) return value.map(formatFieldValue).join(', ');
  if (typeof value === 'object') return Object.values(value).map(formatFieldValue).join(', ');
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  return JSON.stringify(value) ?? '—';
}
