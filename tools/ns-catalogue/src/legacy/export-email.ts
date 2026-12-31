/**
 * Export-ready email, sent when a participant PII export has been uploaded.
 *
 * Frozen copy of `renderExportEmail` and `esc` from
 * `apps/worker/src/services/campaign-process/index.ts`, used by the
 * `ns-catalogue` tool. The counts and the expiry arrive as finished strings,
 * because notification-service fills them in as variables.
 *
 * @module ns-catalogue/legacy
 */

/** Inputs for {@link renderExportEmail}. */
export interface ExportEmailInput {
  orgId: string;
  purpose: string;
  exported: string;
  skipped: string;
  url: string;
  /** Expiry, formatted with its time zone, e.g. `13 Aug 2026, 06:13 UTC`. */
  expiresAt: string;
}

/** Escapes the few HTML metacharacters that can appear in org id / purpose. */
function esc(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

/**
 * Renders the export-ready email. It holds the link only, never PII.
 *
 * @param i - Org, purpose, counts, download link and expiry.
 * @returns The email `subject`, `html`, and plain-text `text`.
 */
export function renderExportEmail(i: ExportEmailInput): {
  subject: string;
  html: string;
  text: string;
} {
  const subject = `PII export ready — ${i.exported} records`;
  const text = [
    'A participant PII export is ready.',
    '',
    `Requested by org: ${i.orgId}`,
    `Purpose: ${i.purpose}`,
    `Records exported: ${i.exported}`,
    `Skipped (not found / not owned): ${i.skipped}`,
    '',
    `Download it before ${i.expiresAt}:`,
    i.url,
    '',
    'After that the link stops working and the file is permanently deleted from storage — so download it now. The file contains personal data; do not forward this link.',
  ].join('\n');
  const html = [
    '<div style="font-family:sans-serif;font-size:14px;line-height:1.5">',
    '<p>A participant PII export is ready.</p>',
    '<ul>',
    `<li>Requested by org: <strong>${esc(i.orgId)}</strong></li>`,
    `<li>Purpose: ${esc(i.purpose)}</li>`,
    `<li>Records exported: <strong>${i.exported}</strong></li>`,
    `<li>Skipped (not found / not owned): <strong>${i.skipped}</strong></li>`,
    '</ul>',
    `<p><a href="${esc(i.url)}">Download the export</a> before <strong>${i.expiresAt}</strong>.</p>`,
    '<p style="color:#a00">After that the link stops working and the file is <strong>permanently deleted</strong> from storage — so download it now. The file contains personal data; do not forward this link.</p>',
    '</div>',
  ].join('');
  return { subject, html, text };
}
