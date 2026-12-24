/**
 * Support / contact-form email, sent to SUPPORT_EMAIL when a coordinator
 * submits the in-app "Contact support" form. Carries the request, the
 * submitter's contact details, a reference and the portal link. Reply-To is
 * the submitter's email when present.
 *
 * Frozen copy of `renderSupportRequest` from
 * `apps/api/src/services/email-templates/support-request.ts`, used by the
 * `ns-catalogue` tool. The type label, submission time and attachment summary
 * arrive as finished strings, because notification-service fills them in as
 * variables.
 *
 * @module ns-catalogue/legacy
 */

import { escapeHtml, renderShell } from './shared.js';

/** Inputs for {@link renderSupportRequest}. */
export interface SupportRequestVars {
  /** Display label of the submission type, e.g. `Complaint`. */
  type: string;
  /** Submitter's name (prefilled from the session, editable at submit). */
  name: string;
  /** Submitter's email, or `null` when not provided. */
  email: string | null;
  /** Submitter's phone, or `null` when not provided. */
  phone: string | null;
  /** Free-text description of the complaint / request. */
  details: string;
  /** Human-readable tracking reference, e.g. `SUP-20260713-A1B2C3`. */
  reference: string;
  /** Portal origin the submission was raised from. Optional. */
  link?: string;
  /** Brand short-name used in the "Team {teamName}" sign-off. */
  teamName: string;
  /** When the form was submitted, formatted with its time zone. */
  submittedAt: string;
  /** Accepted attachments: how many, and the `name (size)` list shown in the body. */
  attachments?: { count: string; list: string };
}

/** Collapse whitespace/newlines to single spaces (safe for an email header). */
function oneLine(s: string): string {
  return s.replace(/\s+/g, ' ').trim();
}

/**
 * Renders the support-request email.
 *
 * @param v - The submitted complaint/request plus resolved submitter details,
 *   reference, portal link, and team (brand) name.
 * @returns The email `subject`, `html`, and plain-text `text` fallback.
 */
export function renderSupportRequest(v: SupportRequestVars): {
  subject: string;
  html: string;
  text: string;
} {
  const label = v.type;
  const link = v.link && v.link.trim() ? v.link.trim() : '';
  const subject = oneLine(
    `Issue Number: ${v.reference} — ${label} from ${v.name}` + (link ? ` from ${link}` : ''),
  );

  const submitted = v.submittedAt;

  const phone = v.phone ?? '—';
  const email = v.email ?? '—';

  const contactRows: Array<[string, string]> = [
    ['Name', v.name],
    ['Phone', phone],
    ['Email', email],
  ];
  const contactRowsHtml = contactRows
    .map(
      ([k, val]) =>
        `<tr><td style="padding:6px 0;color:#475069;width:120px;">${escapeHtml(k)}</td>` +
        `<td style="padding:6px 0;color:#0b1020;">${escapeHtml(val)}</td></tr>`,
    )
    .join('');

  const attachmentList = v.attachments?.list ?? '';
  const attachmentsHtml = attachmentList
    ? `<div style="margin:12px 0;font-size:13px;color:#475069;">Attachments (${
        v.attachments?.count ?? 0
      }): <strong style="color:#0b1020;">${escapeHtml(attachmentList)}</strong></div>`
    : '';

  const linkHtml = link
    ? `<div style="margin:2px 0 12px;font-size:13px;color:#475069;">Raised from <a href="${escapeHtml(
        link,
      )}" style="color:#0b1020;">${escapeHtml(link)}</a></div>`
    : '';

  const body = `
<h1 style="font-size:20px;font-weight:700;margin:0 0 8px;color:#0b1020;">The below ${escapeHtml(
    label,
  )} has been raised by ${escapeHtml(v.name)}</h1>
<div style="margin:2px 0;font-size:13px;color:#475069;">Issue Number: <strong style="color:#0b1020;">${escapeHtml(
    v.reference,
  )}</strong></div>
${linkHtml}
<div style="margin:12px 0;padding:14px;background:#f7f8fb;border-radius:10px;font-size:14px;color:#0b1020;line-height:1.5;white-space:pre-wrap;">${escapeHtml(
    v.details,
  )}</div>
<div style="font-size:14px;font-weight:600;color:#0b1020;margin:18px 0 6px;">Contact details</div>
<table style="border-collapse:collapse;font-size:13px;">${contactRowsHtml}</table>
<div style="margin:12px 0;font-size:13px;color:#475069;">Consent to share contact: <strong style="color:#0b1020;">Yes</strong></div>
${attachmentsHtml}
<div style="margin:2px 0 18px;font-size:12px;color:#475069;">Submitted at: ${escapeHtml(
    submitted,
  )}</div>
<div style="font-size:14px;color:#0b1020;line-height:1.5;">Regards,<br>Team ${escapeHtml(
    v.teamName,
  )}</div>`;

  const html = renderShell({ preheader: subject, bodyHtml: body });

  const text =
    `${subject}\n\n` +
    `The below ${label} has been raised by ${v.name}\n\n` +
    `Issue Number: ${v.reference}\n` +
    (link ? `Raised from: ${link}\n` : '') +
    `\n${v.details}\n\n` +
    `Contact details\n` +
    `Name:  ${v.name}\n` +
    `Phone: ${phone}\n` +
    `Email: ${email}\n\n` +
    `Consent to share contact: Yes\n` +
    (attachmentList ? `Attachments (${v.attachments?.count ?? 0}): ${attachmentList}\n` : '') +
    `Submitted at: ${submitted}\n\n` +
    `Regards,\nTeam ${v.teamName}`;

  return { subject, html, text };
}
