/**
 * Zero-dependency responsive HTML email renderer for Nissan GTR Auto.
 * Escapes all dynamic text and enforces HTTPS-only action links.
 */
import {
  COMPANY_CONTACT_VCARD_URL,
  COMPANY_LOGO_URL,
  COMPANY_NAME,
} from "./message_branding.ts";

export function escapeHtml(text: string): string {
  return text
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function safeHttpsUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim() ?? "";
  if (!trimmed.startsWith("https://")) return null;
  try {
    const parsed = new URL(trimmed);
    return parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function buildBrandedEmailHtml(opts: {
  title: string;
  bodyText: string;
  actionLabel?: string;
  actionUrl?: string;
  footerNote?: string;
}): string {
  const title = escapeHtml(opts.title.trim() || COMPANY_NAME);
  const paragraphs = opts.bodyText
    .replace(/\r\n/g, "\n")
    .split(/\n{2,}/)
    .map((block) => block.trim())
    .filter(Boolean)
    .map((block) => {
      const htmlLines = escapeHtml(block).replace(/\n/g, "<br />");
      return `<p style="margin:0 0 14px 0;font-size:15px;line-height:1.55;color:#1f2937;">${htmlLines}</p>`;
    })
    .join("");

  const safeAction = safeHttpsUrl(opts.actionUrl);
  const actionLabel = escapeHtml(opts.actionLabel?.trim() || "Open link");
  const actionHtml = safeAction
    ? `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:20px 0 8px 0;">
        <tr>
          <td style="border-radius:6px;background-color:#c8102e;">
            <a href="${escapeHtml(safeAction)}" target="_blank" rel="noopener noreferrer" style="display:inline-block;padding:12px 20px;font-family:Arial,Helvetica,sans-serif;font-size:14px;font-weight:700;color:#ffffff;text-decoration:none;border-radius:6px;">${actionLabel}</a>
          </td>
        </tr>
      </table>`
    : "";

  const footerNoteHtml = opts.footerNote?.trim()
    ? `<p style="margin:8px 0 0 0;font-size:12px;line-height:1.45;color:#6b7280;">${escapeHtml(opts.footerNote.trim())}</p>`
    : "";

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <title>${title}</title>
</head>
<body style="margin:0;padding:0;background-color:#f3f4f6;font-family:Arial,Helvetica,sans-serif;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background-color:#f3f4f6;padding:24px 12px;">
    <tr>
      <td align="center">
        <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background-color:#ffffff;border:1px solid #e5e7eb;border-radius:8px;overflow:hidden;">
          <tr>
            <td style="background-color:#111827;padding:18px 24px;">
              <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">
                <tr>
                  <td width="48" valign="middle" style="padding-right:12px;">
                    <img src="${COMPANY_LOGO_URL}" alt="${COMPANY_NAME}" width="40" height="40" style="display:block;border:0;border-radius:6px;" />
                  </td>
                  <td valign="middle">
                    <div style="font-size:16px;font-weight:700;color:#ffffff;letter-spacing:0.2px;">${COMPANY_NAME}</div>
                    <div style="font-size:12px;color:#d1d5db;margin-top:2px;">${title}</div>
                  </td>
                </tr>
              </table>
            </td>
          </tr>
          <tr>
            <td style="padding:24px;">
              ${paragraphs}
              ${actionHtml}
            </td>
          </tr>
          <tr>
            <td style="background-color:#f9fafb;border-top:1px solid #e5e7eb;padding:16px 24px;">
              <p style="margin:0;font-size:12px;line-height:1.5;color:#4b5563;">
                ${COMPANY_NAME} &middot; Harare, Zimbabwe &middot; nissangtrauto.co.zw
              </p>
              <p style="margin:6px 0 0 0;font-size:12px;line-height:1.5;color:#4b5563;">
                <a href="${COMPANY_CONTACT_VCARD_URL}" style="color:#c8102e;text-decoration:underline;font-weight:600;">Save ${COMPANY_NAME} to your contacts</a>
              </p>
              ${footerNoteHtml}
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}
