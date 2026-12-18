import { createWebClient } from "@/lib/supabase";
import {
  buildBrandedDocHeaders,
  isPdfContentType,
} from "@/lib/branded-doc-headers";

export async function downloadQuotationPdf(
  quotationId: string,
  documentNumber: string | null,
  kind: "quotation" | "customer_quotation",
) {
  const base = process.env.NEXT_PUBLIC_SUPABASE_URL?.replace(/\/$/, "");
  const client = createWebClient();
  const accessToken = (await client?.auth.getSession())?.data.session?.access_token;
  if (!base || !accessToken) throw new Error("Authentication required");
  const response = await fetch(`${base}/functions/v1/render-branded-doc`, {
    method: "POST",
    headers: buildBrandedDocHeaders(
      accessToken,
      process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    ),
    body: JSON.stringify({ kind, quotationId }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok || !isPdfContentType(response.headers.get("Content-Type"))) {
    throw new Error("Quotation PDF unavailable");
  }
  const url = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = url;
  const number = documentNumber?.replace(/[^a-z0-9_-]/gi, "-");
  link.download = `gtr-quotation-${number || quotationId}.pdf`;
  link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
