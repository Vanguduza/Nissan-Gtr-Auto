export const MAX_MEDIA_BYTES = 5 * 1024 * 1024;
export const QUARANTINE_TTL_MS = 7 * 24 * 60 * 60 * 1000;

export type QuarantinedMediaCategory = "image" | "voice" | "pdf";
export type QuarantinedMediaMime =
  | "image/jpeg"
  | "image/png"
  | "image/webp"
  | "application/pdf"
  | "audio/ogg"
  | "audio/mp4";

export type SniffedMedia = {
  category: QuarantinedMediaCategory;
  mime: QuarantinedMediaMime;
};

export type MediaUrlValidation =
  | { ok: true; url: URL }
  | { ok: false; reason: "invalid_url" | "insecure_scheme" | "url_credentials_forbidden" | "untrusted_host" | "private_or_metadata_host" };

export type QuarantineBuildResult =
  | {
      ok: true;
      quarantineId: string;
      objectKey: string;
      sha256: string;
      byteLength: number;
      category: QuarantinedMediaCategory;
      mime: QuarantinedMediaMime;
      aiEligible: false;
      createdAt: string;
      expiresAt: string;
    }
  | {
      ok: false;
      reason:
        | "quarantine_disabled"
        | "empty_media"
        | "media_too_large"
        | "unsupported_or_unsafe_media"
        | Extract<MediaUrlValidation, { ok: false }>["reason"];
      aiEligible: false;
    };

export function isMediaQuarantineEnabled(envGet: (k: string) => string | undefined = Deno.env.get): boolean {
  return envGet("WAHA_MEDIA_QUARANTINE_ENABLED") === "true";
}

function startsWithBytes(bytes: Uint8Array, prefix: number[], offset = 0): boolean {
  if (bytes.byteLength < offset + prefix.length) return false;
  for (let i = 0; i < prefix.length; i++) {
    if (bytes[offset + i] !== prefix[i]) return false;
  }
  return true;
}

function looksLikeExecutableOrMarkup(bytes: Uint8Array): boolean {
  // Reject PE/MZ, ELF, Mach-O, shebang, ZIP/Office containers, and SVG/HTML/XML markup.
  if (
    startsWithBytes(bytes, [0x4d, 0x5a]) ||
    startsWithBytes(bytes, [0x7f, 0x45, 0x4c, 0x46]) ||
    startsWithBytes(bytes, [0xfe, 0xed, 0xfa, 0xce]) ||
    startsWithBytes(bytes, [0xce, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xcf, 0xfa, 0xed, 0xfe]) ||
    startsWithBytes(bytes, [0xca, 0xfe, 0xba, 0xbe]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x03, 0x04]) ||
    startsWithBytes(bytes, [0x50, 0x4b, 0x05, 0x06]) ||
    startsWithBytes(bytes, [0x23, 0x21])
  ) {
    return true;
  }
  const headText = new TextDecoder("utf-8", { fatal: false }).decode(bytes.subarray(0, 256)).trimStart().toLowerCase();
  return (
    headText.startsWith("<svg") ||
    headText.startsWith("<?xml") ||
    headText.startsWith("<!doctype") ||
    headText.startsWith("<html") ||
    headText.startsWith("<script")
  );
}

/** Sniffs magic bytes only; ignores unverified filename extensions and rejects spoofed markup. */
export function sniffMediaKind(bytes: Uint8Array, declaredMime?: string): SniffedMedia | null {
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0 || bytes.byteLength > MAX_MEDIA_BYTES) {
    return null;
  }
  if (looksLikeExecutableOrMarkup(bytes)) {
    return null;
  }

  const normalizedDeclared = typeof declaredMime === "string" ? declaredMime.split(";")[0].trim().toLowerCase() : "";
  if (normalizedDeclared === "image/svg+xml" || normalizedDeclared === "text/html" || normalizedDeclared === "application/javascript") {
    return null;
  }

  let detected: SniffedMedia | null = null;
  if (startsWithBytes(bytes, [0xff, 0xd8, 0xff])) {
    detected = { category: "image", mime: "image/jpeg" };
  } else if (startsWithBytes(bytes, [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) {
    detected = { category: "image", mime: "image/png" };
  } else if (
    startsWithBytes(bytes, [0x52, 0x49, 0x46, 0x46], 0) &&
    startsWithBytes(bytes, [0x57, 0x45, 0x42, 0x50], 8) &&
    bytes.byteLength >= 12
  ) {
    detected = { category: "image", mime: "image/webp" };
  } else if (startsWithBytes(bytes, [0x25, 0x50, 0x44, 0x46, 0x2d])) {
    detected = { category: "pdf", mime: "application/pdf" };
  } else if (startsWithBytes(bytes, [0x4f, 0x67, 0x67, 0x53])) {
    detected = { category: "voice", mime: "audio/ogg" };
  } else if (
    startsWithBytes(bytes, [0x66, 0x74, 0x79, 0x70], 4) &&
    (startsWithBytes(bytes, [0x4d, 0x34, 0x41, 0x20], 8) || startsWithBytes(bytes, [0x4d, 0x34, 0x42, 0x20], 8))
  ) {
    detected = { category: "voice", mime: "audio/mp4" };
  }

  if (!detected) return null;
  if (normalizedDeclared && normalizedDeclared !== detected.mime && !(detected.mime === "audio/ogg" && normalizedDeclared === "audio/opus")) {
    return null;
  }
  return detected;
}

function isPrivateOrMetadataHost(hostname: string): boolean {
  const host = hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host === "metadata.google.internal") {
    return true;
  }
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) {
    const parts = host.split(".").map((n) => Number(n));
    if (parts.some((n) => !Number.isInteger(n) || n < 0 || n > 255)) return true;
    const [a, b] = parts;
    if (a === 0 || a === 10 || a === 127) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a >= 224) return true;
  }
  if (host === "::1" || host === "::" || host.startsWith("fe80:") || host.startsWith("fc") || host.startsWith("fd") || host.startsWith("::ffff:")) {
    return true;
  }
  return false;
}

export function validatePrivateMediaFetchUrl(rawUrl: string, allowedHosts: readonly string[]): MediaUrlValidation {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return { ok: false, reason: "invalid_url" };
  }
  if (url.username || url.password) {
    return { ok: false, reason: "url_credentials_forbidden" };
  }
  if (url.protocol !== "https:") {
    return { ok: false, reason: "insecure_scheme" };
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (isPrivateOrMetadataHost(host)) {
    return { ok: false, reason: "private_or_metadata_host" };
  }
  const normalizedAllowlist = allowedHosts.map((h) => h.trim().toLowerCase()).filter(Boolean);
  if (!normalizedAllowlist.includes(host)) {
    return { ok: false, reason: "untrusted_host" };
  }
  return { ok: true, url };
}

function toHex(bytes: ArrayBuffer | Uint8Array): string {
  const arr = bytes instanceof Uint8Array ? bytes : new Uint8Array(bytes);
  return Array.from(arr, (b) => b.toString(16).padStart(2, "0")).join("");
}

export async function buildQuarantineRecord(
  bytes: Uint8Array,
  options: {
    sourceUrl: string;
    allowedHosts: readonly string[];
    declaredMime?: string;
    nowMs?: number;
    enabled?: boolean;
  },
): Promise<QuarantineBuildResult> {
  if (!(options.enabled ?? isMediaQuarantineEnabled())) {
    return { ok: false, reason: "quarantine_disabled", aiEligible: false };
  }
  const urlCheck = validatePrivateMediaFetchUrl(options.sourceUrl, options.allowedHosts);
  if (!urlCheck.ok) {
    return { ok: false, reason: urlCheck.reason, aiEligible: false };
  }
  if (!(bytes instanceof Uint8Array) || bytes.byteLength === 0) {
    return { ok: false, reason: "empty_media", aiEligible: false };
  }
  if (bytes.byteLength > MAX_MEDIA_BYTES) {
    return { ok: false, reason: "media_too_large", aiEligible: false };
  }
  const sniffed = sniffMediaKind(bytes, options.declaredMime);
  if (!sniffed) {
    return { ok: false, reason: "unsupported_or_unsafe_media", aiEligible: false };
  }
  const digest = await crypto.subtle.digest("SHA-256", new Uint8Array(bytes));
  const sha256 = toHex(digest);
  const opaque = toHex(crypto.getRandomValues(new Uint8Array(12)));
  const now = typeof options.nowMs === "number" && Number.isFinite(options.nowMs) ? options.nowMs : Date.now();
  const createdAt = new Date(now).toISOString();
  const expiresAt = new Date(now + QUARANTINE_TTL_MS).toISOString();
  const dayPrefix = createdAt.slice(0, 10);

  return {
    ok: true,
    quarantineId: opaque,
    objectKey: `quarantine/${dayPrefix}/${sha256.slice(0, 16)}/${opaque}`,
    sha256,
    byteLength: bytes.byteLength,
    category: sniffed.category,
    mime: sniffed.mime,
    aiEligible: false,
    createdAt,
    expiresAt,
  };
}
