import { readFile } from "node:fs/promises";
import path from "node:path";
import { buildCompanyVcard } from "@/lib/contact-vcard";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

export async function GET() {
  const publicWaPhone = process.env.NEXT_PUBLIC_WHATSAPP_E164; // nosemgrep: dial.no-client-secrets -- public business contact number, not a token
  const phoneE164 =
    process.env.GTR_OFFICIAL_PHONE_E164 ||
    process.env.NEXT_PUBLIC_CONTACT_PHONE_E164 ||
    publicWaPhone ||
    null;

  const email =
    process.env.GTR_OFFICIAL_EMAIL ||
    process.env.NEXT_PUBLIC_CONTACT_EMAIL ||
    null;

  const siteUrl =
    process.env.NEXT_PUBLIC_SITE_URL || "https://www.nissangtrauto.co.zw";

  let photoBytes: Uint8Array | null = null;
  try {
    photoBytes = await readFile(
      path.join(process.cwd(), "public", "brand", "logo.png"),
    );
  } catch {
    photoBytes = null;
  }

  const vcard = buildCompanyVcard({
    phoneE164,
    email,
    siteUrl,
    photoBytes,
  });

  return new Response(vcard, {
    status: 200,
    headers: {
      "Content-Type": "text/vcard; charset=utf-8",
      "Content-Disposition": 'attachment; filename="Nissan-GTR-Auto.vcf"',
      "Cache-Control": "public, max-age=3600",
    },
  });
}
