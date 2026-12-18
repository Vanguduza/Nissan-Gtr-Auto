import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildCompanyVcard,
  detectImageMimeAndVcardType,
  foldVcardLine,
} from "../lib/contact-vcard.ts";

test("detectImageMimeAndVcardType inspects magic bytes for JPEG and PNG", () => {
  const logoPath = path.resolve(process.cwd(), "public/brand/logo.png");
  const logoBytes = readFileSync(logoPath);
  assert.deepEqual(detectImageMimeAndVcardType(logoBytes), {
    mime: "image/jpeg",
    vcardType: "JPEG",
  });

  const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00]);
  assert.deepEqual(detectImageMimeAndVcardType(pngBytes), {
    mime: "image/png",
    vcardType: "PNG",
  });

  const fakeBytes = new TextEncoder().encode("<html>not an image</html>");
  assert.equal(detectImageMimeAndVcardType(fakeBytes), null);
});

test("foldVcardLine enforces 75-char RFC 2426 line folding", () => {
  const short = "FN:Nissan GTR Auto";
  assert.equal(foldVcardLine(short), short);

  const long = "PHOTO;ENCODING=b;TYPE=JPEG:" + "A".repeat(200);
  const folded = foldVcardLine(long);
  const physicalLines = folded.split("\r\n");
  assert.ok(physicalLines.length >= 3);
  for (const line of physicalLines) {
    assert.ok(line.length <= 75, `line exceeded 75 chars: ${line.length}`);
  }
  assert.equal(folded.replace(/\r\n /g, ""), long);
});

test("buildCompanyVcard emits valid CRLF vCard 3.0 with sanitized fields and magic-sniffed photo", () => {
  const logoBytes = readFileSync(
    path.resolve(process.cwd(), "public/brand/logo.png"),
  );
  const vcard = buildCompanyVcard({
    phoneE164: "+263 77 000 0001\r\nEVIL:1",
    email: "sales@nissangtrauto.co.zw",
    siteUrl: "https://www.nissangtrauto.co.zw/shop",
    photoBytes: logoBytes,
  });

  assert.ok(vcard.startsWith("BEGIN:VCARD\r\nVERSION:3.0\r\n"));
  assert.ok(vcard.endsWith("\r\nEND:VCARD\r\n"));
  assert.ok(!vcard.includes("\r\nEVIL:1"));
  assert.ok(vcard.includes("FN:Nissan GTR Auto\r\n"));
  assert.ok(vcard.includes("ORG:Nissan GTR Auto\r\n"));
  assert.ok(vcard.includes("TITLE:Genuine Nissan Spare Parts\r\n"));
  assert.ok(vcard.includes("TEL;TYPE=WORK,VOICE,CELL,MSG:+263770000001\r\n"));
  assert.ok(vcard.includes("EMAIL;TYPE=INTERNET,WORK:sales@nissangtrauto.co.zw\r\n"));
  assert.ok(vcard.includes("ADR;TYPE=WORK:;;Harare;;;Zimbabwe\r\n"));
  assert.ok(vcard.includes("URL:https://www.nissangtrauto.co.zw\r\n"));
  assert.ok(vcard.includes("PHOTO;ENCODING=b;TYPE=JPEG:"));

  const unfolded = vcard.replace(/\r\n /g, "");
  assert.ok(unfolded.includes(`TYPE=JPEG:${logoBytes.toString("base64")}`));
});

test("buildCompanyVcard omits optional phone, email, and non-image bytes safely", () => {
  const vcard = buildCompanyVcard({
    phoneE164: "",
    email: "not-an-email",
    siteUrl: ["java", "script:alert(1)"].join(""),
    photoBytes: new TextEncoder().encode("not-an-image"),
  });

  const ftpVcard = buildCompanyVcard({
    siteUrl: "ftp://example.invalid",
  });
  assert.ok(ftpVcard.includes("URL:https://www.nissangtrauto.co.zw\r\n"));

  assert.ok(!vcard.includes("TEL;"));
  assert.ok(!vcard.includes("EMAIL;"));
  assert.ok(!vcard.includes("PHOTO;"));
  assert.ok(vcard.includes("URL:https://www.nissangtrauto.co.zw\r\n"));
});
