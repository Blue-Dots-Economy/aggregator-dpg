/**
 * Display helpers for profile fields on the verify popup (web app).
 *
 * @module apps/web/src/lib/verification-fields
 */

/** Turns a field key such as `alternate_phone` into a label such as "Alternate phone". */
export function fieldLabel(field: string): string {
  const words = field.replace(/[_-]+/g, ' ').trim();
  return words ? words.charAt(0).toUpperCase() + words.slice(1) : field;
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
