/**
 * Canonical company sender identity & message branding helpers.
 * Zero external dependencies so Deno Edge bundles stay offline and frozen.
 */

export const COMPANY_NAME = "Nissan GTR Auto";
export const COMPANY_ORIGIN = "https://www.nissangtrauto.co.zw";
export const COMPANY_LOGO_URL = "https://www.nissangtrauto.co.zw/brand/logo.png";
export const COMPANY_CONTACT_VCARD_URL =
  "https://www.nissangtrauto.co.zw/contact.vcf";

/** Strip CR/LF/control chars and collapse whitespace for header-safe values. */
export function sanitizeHeaderValue(value: string): string {
  return value
    .replace(/[\u0000-\u001f\u007f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Format an RFC 5322 sender address with a visible company display name.
 * Preserves values that already carry a `Name <addr>` angle-bracket format.
 */
export function formatEmailSender(
  rawFrom: string,
  displayName?: string | null,
): string {
  const cleanFrom = sanitizeHeaderValue(rawFrom);
  if (!cleanFrom) return "";
  if (/<[^>]+>/.test(cleanFrom)) {
    return cleanFrom;
  }
  const cleanedName = sanitizeHeaderValue(displayName ?? "").replace(
    /["<>]/g,
    "",
  );
  const name = cleanedName || COMPANY_NAME;
  return `${name} <${cleanFrom}>`;
}

/**
 * Ensure SMS messages lead with the full company name for immediate recognition
 * on lock-screen previews even before a recipient saves the SIM number.
 */
export function brandSmsText(body: string, maxLen = 1600): string {
  const trimmed = body.trim();
  if (!trimmed || maxLen <= 0) return "";
  let branded = trimmed.replace(
    /^GTR Auto(?=$|[\s:\u2013\u2014-])/i,
    COMPANY_NAME,
  );
  if (!/^Nissan GTR Auto(?=$|[\s:\u2013\u2014-])/i.test(branded)) {
    branded = `${COMPANY_NAME}: ${branded}`;
  }
  return branded.slice(0, maxLen);
}

/**
 * Ensure WhatsApp messages lead with bold *Nissan GTR Auto* while preserving
 * trailing lines (such as receipt URLs or deep-links) verbatim.
 */
export function brandWhatsAppText(body: string, maxLen = 4096): string {
  const trimmed = body.trim();
  if (!trimmed || maxLen <= 0) return "";
  let branded: string;
  if (/^\*Nissan GTR Auto\*/.test(trimmed)) {
    branded = trimmed;
  } else if (/^(?:Nissan )?GTR Auto(?=$|[\s:\u2013\u2014-])/i.test(trimmed)) {
    branded = trimmed.replace(
      /^(?:Nissan )?GTR Auto(?=$|[\s:\u2013\u2014-])/i,
      `*${COMPANY_NAME}*`,
    );
  } else {
    branded = `*${COMPANY_NAME}*\n${trimmed}`;
  }
  return branded.slice(0, maxLen);
}
