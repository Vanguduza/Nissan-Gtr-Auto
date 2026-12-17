import { assert, assertEquals } from "jsr:@std/assert@1";
import {
  buildQuarantineRecord,
  isMediaQuarantineEnabled,
  MAX_MEDIA_BYTES,
  QUARANTINE_TTL_MS,
  sniffMediaKind,
  validatePrivateMediaFetchUrl,
} from "./waha_media_quarantine.ts";

const JPEG_BYTES = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
const PNG_BYTES = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
const WEBP_BYTES = new Uint8Array([0x52, 0x49, 0x46, 0x46, 0x10, 0x00, 0x00, 0x00, 0x57, 0x45, 0x42, 0x50]);
const PDF_BYTES = new TextEncoder().encode("%PDF-1.7\n");
const OGG_BYTES = new TextEncoder().encode("OggS\x00\x02");
const M4A_BYTES = new Uint8Array([0x00, 0x00, 0x00, 0x14, 0x66, 0x74, 0x79, 0x70, 0x4d, 0x34, 0x41, 0x20]);

Deno.test("media quarantine defaults to off unless explicitly enabled", () => {
  assertEquals(isMediaQuarantineEnabled(() => undefined), false);
  assertEquals(isMediaQuarantineEnabled(() => "false"), false);
  assertEquals(isMediaQuarantineEnabled((k) => (k === "WAHA_MEDIA_QUARANTINE_ENABLED" ? "true" : undefined)), true);
});

Deno.test("sniffMediaKind accepts verified image, voice, and pdf magic bytes only", () => {
  assertEquals(sniffMediaKind(JPEG_BYTES, "image/jpeg"), { category: "image", mime: "image/jpeg" });
  assertEquals(sniffMediaKind(PNG_BYTES, "image/png"), { category: "image", mime: "image/png" });
  assertEquals(sniffMediaKind(WEBP_BYTES, "image/webp"), { category: "image", mime: "image/webp" });
  assertEquals(sniffMediaKind(PDF_BYTES, "application/pdf"), { category: "pdf", mime: "application/pdf" });
  assertEquals(sniffMediaKind(OGG_BYTES, "audio/opus; codecs=opus"), { category: "voice", mime: "audio/ogg" });
  assertEquals(sniffMediaKind(M4A_BYTES, "audio/mp4"), { category: "voice", mime: "audio/mp4" });
  // Mismatched declared MIME vs sniffed magic bytes is rejected.
  assertEquals(sniffMediaKind(JPEG_BYTES, "application/pdf"), null);
});

Deno.test("sniffMediaKind rejects executables, archives, SVG/HTML markup, and oversized media", () => {
  const exe = new Uint8Array([0x4d, 0x5a, 0x90, 0x00]);
  const elf = new Uint8Array([0x7f, 0x45, 0x4c, 0x46, 0x02]);
  const zip = new Uint8Array([0x50, 0x4b, 0x03, 0x04, 0x14]);
  const svg = new TextEncoder().encode("  <svg onload=alert(1)></svg>");
  const html = new TextEncoder().encode("<!DOCTYPE html><html></html>");
  for (const bad of [exe, elf, zip, svg, html, new Uint8Array(0)]) {
    assertEquals(sniffMediaKind(bad), null);
  }
  const oversized = new Uint8Array(MAX_MEDIA_BYTES + 1);
  oversized.set(JPEG_BYTES, 0);
  assertEquals(sniffMediaKind(oversized), null);
});

Deno.test("validatePrivateMediaFetchUrl blocks SSRF, metadata, credentials, and HTTP", () => {
  const allow = ["waha.gtr.example.invalid"];
  assertEquals(validatePrivateMediaFetchUrl("https://waha.gtr.example.invalid/api/files/abc", allow).ok, true);
  assertEquals(validatePrivateMediaFetchUrl("http://waha.gtr.example.invalid/api/files/abc", allow), { ok: false, reason: "insecure_scheme" });
  assertEquals(validatePrivateMediaFetchUrl("https://user:pass@waha.gtr.example.invalid/x", allow), { ok: false, reason: "url_credentials_forbidden" });
  assertEquals(validatePrivateMediaFetchUrl("https://169.254.169.254/latest/meta-data", allow), { ok: false, reason: "private_or_metadata_host" });
  assertEquals(validatePrivateMediaFetchUrl("https://127.0.0.1/files/a", allow), { ok: false, reason: "private_or_metadata_host" });
  assertEquals(validatePrivateMediaFetchUrl("https://10.0.0.8/files/a", allow), { ok: false, reason: "private_or_metadata_host" });
  assertEquals(validatePrivateMediaFetchUrl("https://metadata.google.internal/computeMetadata", allow), { ok: false, reason: "private_or_metadata_host" });
  assertEquals(validatePrivateMediaFetchUrl("https://evil.example.invalid/files/a", allow), { ok: false, reason: "untrusted_host" });
});

Deno.test("buildQuarantineRecord emits opaque non-AI key with 7-day expiry when enabled", async () => {
  const allow = ["waha.gtr.example.invalid"];
  const disabled = await buildQuarantineRecord(JPEG_BYTES, {
    sourceUrl: "https://waha.gtr.example.invalid/media/invoice-photo.jpg",
    allowedHosts: allow,
    declaredMime: "image/jpeg",
    enabled: false,
  });
  assertEquals(disabled, { ok: false, reason: "quarantine_disabled", aiEligible: false });

  const nowMs = Date.parse("2026-12-17T12:00:00.000Z");
  const built = await buildQuarantineRecord(JPEG_BYTES, {
    sourceUrl: "https://waha.gtr.example.invalid/media/+263771234567-secret-name.jpg",
    allowedHosts: allow,
    declaredMime: "image/jpeg",
    nowMs,
    enabled: true,
  });
  assert(built.ok);
  assertEquals(built.aiEligible, false);
  assertEquals(built.category, "image");
  assertEquals(built.mime, "image/jpeg");
  assertEquals(built.byteLength, JPEG_BYTES.byteLength);
  assertEquals(built.createdAt, "2026-12-17T12:00:00.000Z");
  assertEquals(built.expiresAt, new Date(nowMs + QUARANTINE_TTL_MS).toISOString());
  assert(built.objectKey.startsWith("quarantine/2026-12-17/"));
  assert(!built.objectKey.includes("secret-name"));
  assert(!built.objectKey.includes("263771234567"));
  assertEquals(built.sha256.length, 64);
});
