/**
 * RFC 2426 vCard 3.0 generator for Nissan GTR Auto's official contact card.
 * Sniffs JPEG/PNG magic bytes rather than trusting file extensions.
 */

export type DetectedImageType = {
  mime: string;
  vcardType: "JPEG" | "PNG";
};

function cleanVcardValue(value: string | null | undefined): string {
  const firstLine = (value ?? "").split(/[\r\n]/, 1)[0] ?? "";
  return firstLine.replace(/[\u0000-\u001f\u007f]+/g, " ").trim();
}

export function detectImageMimeAndVcardType(
  bytes: Uint8Array,
): DetectedImageType | null {
  if (
    bytes.length >= 3 &&
    bytes[0] === 0xff &&
    bytes[1] === 0xd8 &&
    bytes[2] === 0xff
  ) {
    return { mime: "image/jpeg", vcardType: "JPEG" };
  }
  if (
    bytes.length >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return { mime: "image/png", vcardType: "PNG" };
  }
  return null;
}

/** Fold physical lines to at most 75 characters per RFC 2426 §2.6. */
export function foldVcardLine(line: string): string {
  if (line.length <= 75) return line;
  const chunks: string[] = [line.slice(0, 75)];
  for (let i = 75; i < line.length; i += 74) {
    chunks.push(line.slice(i, i + 74));
  }
  return chunks.join("\r\n ");
}

function encodeBase64(bytes: Uint8Array): string {
  if (typeof Buffer !== "undefined") {
    return Buffer.from(bytes).toString("base64");
  }
  let binary = "";
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

function safeSiteUrl(raw?: string | null): string {
  const fallback = "https://www.nissangtrauto.co.zw";
  const cleaned = cleanVcardValue(raw);
  if (!cleaned) return fallback;
  try {
    const parsed = new URL(
      cleaned.includes("://") ? cleaned : `https://${cleaned}`,
    );
    if (parsed.protocol === "https:" || parsed.protocol === "http:") {
      return parsed.origin;
    }
  } catch {
    /* keep fallback */
  }
  return fallback;
}

export function buildCompanyVcard(opts: {
  phoneE164?: string | null;
  email?: string | null;
  siteUrl?: string | null;
  photoBytes?: Uint8Array | null;
}): string {
  const lines: string[] = [
    "BEGIN:VCARD",
    "VERSION:3.0",
    "FN:Nissan GTR Auto",
    "N:Nissan GTR Auto;;;;",
    "ORG:Nissan GTR Auto",
    "TITLE:Genuine Nissan Spare Parts",
  ];

  const digits = cleanVcardValue(opts.phoneE164).replace(/\D/g, "");
  if (digits.length >= 8 && digits.length <= 15) {
    lines.push(`TEL;TYPE=WORK,VOICE,CELL,MSG:+${digits}`);
  }

  const email = cleanVcardValue(opts.email);
  if (email && /^[^\s@;]+@[^\s@;]+\.[^\s@;]+$/.test(email)) {
    lines.push(`EMAIL;TYPE=INTERNET,WORK:${email}`);
  }

  lines.push("ADR;TYPE=WORK:;;Harare;;;Zimbabwe");
  lines.push(`URL:${safeSiteUrl(opts.siteUrl)}`);
  lines.push(
    "NOTE:Official Nissan GTR Auto parts counter, receipts, and order updates.",
  );

  if (opts.photoBytes && opts.photoBytes.length > 0) {
    const detected = detectImageMimeAndVcardType(opts.photoBytes);
    if (detected) {
      const b64 = encodeBase64(opts.photoBytes);
      lines.push(`PHOTO;ENCODING=b;TYPE=${detected.vcardType}:${b64}`);
    }
  }

  lines.push("END:VCARD");
  return `${lines.map(foldVcardLine).join("\r\n")}\r\n`;
}
