/**
 * Render branded PDFs for quotations, statements, payslips, IDs and business cards.
 * Staff JWT required. Tax-agnostic — no ZIMRA / fiscal QR.
 *
 * Page sizes (pdf-lib pt via mmToPt in branded_docs_pdf):
 * - quotation / statement / payslip: A4
 * - id_card: CR80 85.6×54 mm
 * - business_card: 90×50 mm
 *
 * POST { kind, ...payload } → application/pdf
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { corsHeaders, jsonResponse } from "../_shared/payment_edge.ts";
import {
  buildBusinessCardPdf,
  buildIdCardPdf,
  buildPayslipPdf,
  buildQuotationPdf,
  buildStatementPdf,
  type BrandedQuotationPdfInput,
} from "../_shared/branded_docs_pdf.ts";

type Kind = "customer_quotation" | "quotation" | "statement" | "payslip" | "id_card" | "business_card";

Deno.serve(async (req) => {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }
  if (req.method !== "POST") {
    return jsonResponse({ error: "POST required" }, 405, cors);
  }

  const supabaseUrl = Deno.env.get("SUPABASE_URL")?.trim();
  const anonKey = Deno.env.get("SUPABASE_ANON_KEY")?.trim();
  if (!supabaseUrl || !anonKey) {
    return jsonResponse({ error: "misconfigured" }, 503, cors);
  }

  const auth = req.headers.get("Authorization") ?? "";
  if (!auth.toLowerCase().startsWith("bearer ")) {
    return jsonResponse({ error: "unauthorized" }, 401, cors);
  }

  const userClient = createClient(supabaseUrl, anonKey, {
    global: { headers: { Authorization: auth } },
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: userData, error: userErr } = await userClient.auth.getUser();
  if (userErr || !userData.user) {
    return jsonResponse({ error: "unauthorized" }, 401, cors);
  }

  let body: Record<string, unknown>;
  try {
    body = await req.json();
  } catch {
    return jsonResponse({ error: "invalid JSON" }, 400, cors);
  }

  const kind = String(body.kind ?? "") as Kind;
  if (kind !== "customer_quotation") {
    const { data: isStaff, error: staffErr } = await userClient.rpc("is_staff");
    if (staffErr || !isStaff) {
      return jsonResponse({ error: "staff only" }, 403, cors);
    }
  }
  let bytes: Uint8Array;

  try {
    if (kind === "quotation" || kind === "customer_quotation") {
      const id = body.quotationId;
      if (typeof id !== "string" || !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) {
        return jsonResponse({ error: "quotation ID required" }, 400, cors);
      }
      const rpc = kind === "customer_quotation" ? "get_my_gtr_shared_quotation" : "get_pos_quotation_document";
      const { data: quotation, error } = await userClient.rpc(rpc, {
        p_quotation_id: id,
      });
      if (error?.code === "42501") {
        return jsonResponse({ error: "quotation permission required" }, 403, cors);
      }
      if (error) return jsonResponse({ error: "quotation lookup failed" }, 503, cors);
      if (!quotation?.lines?.length) return jsonResponse({ error: "quotation unavailable" }, 404, cors);
      bytes = await buildQuotationPdf(quotation as BrandedQuotationPdfInput);
    } else if (kind === "statement") {
      bytes = await buildStatementPdf({
        storeName: String(body.storeName ?? "Nissan GTR Auto"),
        storeCode: (body.storeCode as string) ?? null,
        documentLabel: String(body.documentLabel ?? "Statement"),
        currency: String(body.currency ?? "USD"),
        exchangeRate: body.exchangeRate != null
          ? Number(body.exchangeRate)
          : null,
        asOf: (body.asOf as string) ?? null,
        partyName: (body.partyName as string) ?? null,
        openingBalance: body.openingBalance != null
          ? Number(body.openingBalance)
          : undefined,
        closingBalance: body.closingBalance != null
          ? Number(body.closingBalance)
          : undefined,
        lines: Array.isArray(body.lines)
          ? body.lines.map((l) => {
            const row = l as Record<string, unknown>;
            return {
              description: String(row.description ?? ""),
              qty: row.qty != null ? Number(row.qty) : undefined,
              unitPrice: row.unitPrice != null
                ? Number(row.unitPrice)
                : undefined,
              lineTotal: Number(row.lineTotal ?? 0),
            };
          })
          : [],
      });
    } else if (kind === "payslip") {
      bytes = await buildPayslipPdf({
        storeName: String(body.storeName ?? "Nissan GTR Auto"),
        employeeName: String(body.employeeName ?? ""),
        employeeCode: String(body.employeeCode ?? ""),
        periodStart: String(body.periodStart ?? ""),
        periodEnd: String(body.periodEnd ?? ""),
        currency: String(body.currency ?? "USD"),
        grossPay: Number(body.grossPay ?? 0),
        manualDeductions: Array.isArray(body.manualDeductions)
          ? body.manualDeductions.map((d) => {
            const row = d as Record<string, unknown>;
            return {
              label: String(row.label ?? "Deduction"),
              amount: Number(row.amount ?? 0),
            };
          })
          : [],
        netPay: Number(body.netPay ?? 0),
      });
    } else if (kind === "id_card") {
      const { data: identity, error: identityError } = await userClient.rpc("staff_identity_card_payload", {
        p_employee_code: String(body.employeeCode ?? ""),
      });
      if (identityError || !identity || typeof identity !== "object") {
        return jsonResponse({ error: "own employee card or HR/admin permission required" }, 403, cors);
      }
      const card = identity as Record<string, unknown>;
      let photoBytes: Uint8Array | null = null;
      if (typeof card.photoStoragePath === "string" && card.photoStoragePath) {
        const { data: photo, error: photoError } = await userClient.storage.from("employee-photos").download(card.photoStoragePath);
        if (photoError) return jsonResponse({ error: "employee photo is unavailable" }, 409, cors);
        if (photo && photo.size > 5 * 1024 * 1024) return jsonResponse({ error: "employee photo exceeds the printable size limit" }, 409, cors);
        if (photo) {
          const bytes = new Uint8Array(await photo.arrayBuffer());
          if ((bytes[0] === 0xff && bytes[1] === 0xd8) ||
            (bytes[0] === 0x89 && bytes[1] === 0x50 && bytes[2] === 0x4e && bytes[3] === 0x47)) photoBytes = bytes;
          else return jsonResponse({ error: "use a JPEG or PNG staff photo for the printable card" }, 409, cors);
        }
      }
      bytes = await buildIdCardPdf({
        storeName: String(card.storeName ?? "Nissan GTR Auto"), fullName: String(card.fullName ?? ""),
        roleTitle: String(card.roleTitle ?? ""), staffRole: typeof card.staffRole === "string" ? card.staffRole : null,
        employeeCode: String(card.employeeCode ?? ""), verifyUrl: typeof card.verifyUrl === "string" ? card.verifyUrl : null,
        photoBytes,
      });
    } else if (kind === "business_card") {
      bytes = await buildBusinessCardPdf({
        storeName: String(body.storeName ?? "Nissan GTR Auto"),
        fullName: String(body.fullName ?? ""),
        roleTitle: String(body.roleTitle ?? ""),
        employeeCode: String(body.employeeCode ?? ""),
        phone: (body.phone as string) ?? null,
        email: (body.email as string) ?? null,
        domain: (body.domain as string) ?? "nissangtrauto.co.zw",
      });
    } else {
      return jsonResponse(
        { error: "kind must be customer_quotation|quotation|statement|payslip|id_card|business_card" },
        400,
        cors,
      );
    }
  } catch (e) {
    console.error("render-branded-doc:", e);
    return jsonResponse({ error: "render failed" }, 500, cors);
  }

  return new Response(new Uint8Array(bytes).buffer, {
    status: 200,
    headers: {
      ...cors,
      "Content-Type": "application/pdf",
      "Cache-Control": "private, no-store",
      "Content-Disposition": `attachment; filename="gtr-${kind}.pdf"`,
    },
  });
});
