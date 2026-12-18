/**
 * Customer receipt PDF generate + channel send drain.
 * Tax-agnostic; no ZIMRA/FDMS/fiscal QR. PDF links use nissangtrauto.co.zw.
 * Storage bucket: customer-receipts (private).
 *
 * AuthZ: x-worker-secret ↔ WORKER_SHARED_SECRET (or local unverified stub).
 * Channel secrets fail closed unless WORKER_ALLOW_UNVERIFIED_LOCAL=1 with
 * WORKER_SHARED_SECRET unset.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { publicReceiptStorageUrl } from "../_shared/public_receipt_storage_url.ts";
import {
  allowLocalChannelStub,
  jsonErr,
  jsonOk,
} from "../_shared/channel_env.ts";
import { buildReceiptPdf } from "../_shared/receipt_pdf.ts";
import { getSmsGatewayConfig, sendSms } from "../_shared/sms_gateway.ts";
import {
  brandSmsText,
  brandWhatsAppText,
} from "../_shared/message_branding.ts";
import { buildBrandedEmailHtml } from "../_shared/branded_email.ts";
import {
  bytesToBase64,
  getEmailSendConfig,
  sendEmail,
} from "../_shared/email_send.ts";
import {
  getWhatsAppCloudConfig,
  sendWhatsAppDocument,
} from "../_shared/whatsapp_cloud.ts";

import { readWahaReceiptConfig, readBoundedReceipt, runWahaReceiptWorker, type WahaReceiptConfig } from "../_shared/waha_receipt_worker.ts";

const BUCKET = "customer-receipts";

import { drainReceiptChannels, ReceiptNotSubmitted, type OutboxRow } from "./drain.ts";

function serviceClient(): SupabaseClient {
  return createClient(
    Deno.env.get("SUPABASE_URL")!,
    Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
  );
}

async function loadReceiptData(supabase: SupabaseClient, documentId: string) {
  const { data: inv, error: invErr } = await supabase
    .from("sales_invoices")
    .select(
      "id, doc_type, status, document_number, currency, exchange_rate_applied, subtotal, total, amount_paid, posted_at, customer_display_name, customer_business_name, customer_phone_e164, customer_email, warehouse_id, vehicle_model_name, vehicle_generation, vehicle_chassis_code, vehicle_engine_code, vehicle_contexts",
    )
    .eq("id", documentId)
    .maybeSingle();
  if (invErr) throw new Error(invErr.message);
  if (!inv || inv.status !== "posted") {
    throw new Error("posted invoice/credit note required");
  }

  let wh: { code: string; name: string } | null = null;
  if (inv.warehouse_id) {
    const { data: warehouse, error: warehouseErr } = await supabase
      .from("warehouses")
      .select("code, name")
      .eq("id", inv.warehouse_id)
      .maybeSingle();
    if (warehouseErr) throw new Error("Receipt warehouse lookup failed");
    wh = warehouse;
  }

  const { data: lines, error: lineErr } = await supabase
    .from("sales_invoice_lines")
    .select(
      "qty, unit_price, line_total, is_core_charge, stock_item_id",
    )
    .eq("invoice_id", documentId)
    .order("created_at", { ascending: true });
  if (lineErr) throw new Error(lineErr.message);

  const itemIds = [...new Set((lines ?? []).map((l) => l.stock_item_id))];
  const itemMap = new Map<
    string,
    { oem_part_number: string; description: string | null }
  >();
  if (itemIds.length) {
    const { data: items, error: itemsErr } = await supabase
      .from("stock_items")
      .select("id, oem_part_number, description")
      .in("id", itemIds);
    if (itemsErr) throw new Error("Receipt item lookup failed");
    for (const it of items ?? []) {
      itemMap.set(it.id, {
        oem_part_number: it.oem_part_number,
        description: it.description,
      });
    }
  }

  const { data: allocations, error: allocationErr } = await supabase
    .from("payment_allocations")
    .select("amount, payment_entry_id")
    .eq("sales_invoice_id", documentId);

  if (allocationErr) throw new Error("Receipt payment allocation lookup failed");
  const peIds = [
    ...new Set((allocations ?? []).map((a) => a.payment_entry_id).filter(Boolean)),
  ];
  const peMap = new Map<
    string,
    { tender: string; currency: string; status: string }
  >();
  if (peIds.length) {
    const { data: entries, error: entriesErr } = await supabase
      .from("payment_entries")
      .select("id, tender, currency, status")
      .in("id", peIds);
    if (entriesErr) throw new Error("Receipt payment lookup failed");
    for (const pe of entries ?? []) {
      peMap.set(pe.id, {
        tender: pe.tender,
        currency: pe.currency,
        status: pe.status,
      });
    }
  }

  const tenders: { tender: string; amount: number; currency: string }[] = [];
  for (const a of allocations ?? []) {
    const pe = peMap.get(a.payment_entry_id);
    if (!pe || pe.status !== "posted") continue;
    tenders.push({
      tender: pe.tender,
      amount: Number(a.amount),
      currency: pe.currency,
    });
  }

  const pdfLines = (lines ?? []).map((l) => {
    const item = itemMap.get(l.stock_item_id);
    return {
      description:
        item?.description?.trim() || item?.oem_part_number || "Part",
      qty: Number(l.qty),
      unitPrice: Number(l.unit_price),
      lineTotal: Number(l.line_total),
      isCoreCharge: Boolean(l.is_core_charge),
    };
  });

  return { inv, wh, pdfLines, tenders };
}

async function generateAndStorePdf(
  supabase: SupabaseClient,
  documentId: string,
): Promise<{ artifactId: string; storagePath: string; downloadUrl: string | null }> {
  const { inv, wh, pdfLines, tenders } = await loadReceiptData(
    supabase,
    documentId,
  );
  const isCredit = inv.doc_type === "credit_note";
  const documentLabel = inv.document_number || inv.id;
  const { bytes, sha256Hex, byteSize } = await buildReceiptPdf({
    storeName: wh?.name || "Nissan GTR Auto",
    storeCode: wh?.code ?? null,
    documentLabel,
    docKind: isCredit ? "Credit" : "Sale",
    currency: inv.currency,
    exchangeRate: Number(inv.exchange_rate_applied),
    postedAt: inv.posted_at,
    subtotal: Number(inv.subtotal),
    total: Number(inv.total),
    amountPaid: Number(inv.amount_paid),
    lines: pdfLines,
    tenders,
    customerName: inv.customer_business_name || inv.customer_display_name || null,
    customerContactName: inv.customer_business_name ? inv.customer_display_name : null,
    customerContact: [inv.customer_email, inv.customer_phone_e164].filter(Boolean).join(" · ") || null,
    vehicleLabel: inv.vehicle_model_name
      ? [inv.vehicle_model_name, inv.vehicle_generation || inv.vehicle_chassis_code, inv.vehicle_engine_code]
          .filter(Boolean)
          .join(" · ")
      : null,
    vehicleLabels: Array.isArray(inv.vehicle_contexts)
      ? inv.vehicle_contexts.map((v: Record<string, unknown>) =>
          [v.model_name, v.generation || v.chassis_code, v.engine_code].filter(Boolean).join(" · ")
        ).filter(Boolean)
      : null,
  });

  const storagePath = `${documentId}/${sha256Hex}.pdf`;
  const { error: upErr } = await supabase.storage
    .from(BUCKET)
    .upload(storagePath, bytes, {
      contentType: "application/pdf",
      upsert: true,
    });
  if (upErr) throw new Error(`storage upload: ${upErr.message}`);

  const { data: art, error: artErr } = await supabase.rpc(
    "mark_receipt_pdf_ready_v2",
    {
      p_document_id: documentId,
      p_storage_path: storagePath,
      p_amount_paid: Number(inv.amount_paid),
      p_byte_size: byteSize,
      p_content_sha256: sha256Hex,
    },
  );
  if (artErr) throw new Error(artErr.message);

  const { data: artifact, error: readErr } = await supabase
    .from("receipt_pdf_artifacts")
    .select("download_url")
    .eq("id", art)
    .maybeSingle();

  if (readErr || !artifact?.download_url) throw new Error("Receipt artifact registration not confirmed");
  return {
    artifactId: art as string,
    storagePath,
    downloadUrl: artifact?.download_url ?? null,
  };
}

async function fetchPdfBytes(
  supabase: SupabaseClient,
  storagePath: string | null,
): Promise<Uint8Array | null> {
  if (!storagePath) return null;
  const { data, error } = await supabase.storage
    .from(BUCKET)
    .download(storagePath);
  if (error || !data) return null;
  return new Uint8Array(await data.arrayBuffer());
}

async function sendOutboxChannel(supabase: SupabaseClient, row: OutboxRow) {
  const to = row.recipient;
  const body = row.summary_body;
  if (!row.pdf_storage_path || !row.download_url) throw new ReceiptNotSubmitted("Receipt PDF not ready");
  if (row.channel === "sms") {
    const cfg = getSmsGatewayConfig();
    if (!cfg) throw new ReceiptNotSubmitted("SMS gateway unavailable");
    return await sendSms(cfg, to, brandSmsText(body));
  }
  if (row.channel === "email") {
    const cfg = getEmailSendConfig();
    if (!cfg) throw new ReceiptNotSubmitted("Email gateway unavailable");
    const pdfBytes = await fetchPdfBytes(supabase, row.pdf_storage_path);
    if (!pdfBytes) throw new ReceiptNotSubmitted("Receipt attachment unavailable");
    return await sendEmail(cfg, {
      to,
      subject: "Your Nissan GTR Auto receipt",
      text: `${body}\n\nDownload: ${row.download_url}`,
      html: buildBrandedEmailHtml({
        title: "Your Nissan GTR Auto receipt",
        bodyText: body,
        actionLabel: "Download receipt PDF",
        actionUrl: row.download_url,
      }),
      attachments: [{filename:"receipt.pdf",contentBase64:bytesToBase64(pdfBytes),contentType:"application/pdf"}],
    });
  }
  if (row.channel === "whatsapp") {
    const cfg = getWhatsAppCloudConfig();
    if (!cfg) throw new ReceiptNotSubmitted("WhatsApp gateway unavailable");
    const {data:signed,error} = await supabase.storage.from(BUCKET).createSignedUrl(row.pdf_storage_path,3600);
    if(error || !signed?.signedUrl) throw new ReceiptNotSubmitted("Receipt document unavailable");
    let link:string;
    try { link=publicReceiptStorageUrl(signed.signedUrl,row.pdf_storage_path); }
    catch { throw new ReceiptNotSubmitted("Receipt document URL unavailable"); }
    return await sendWhatsAppDocument(cfg,to,{link,filename:"receipt.pdf",caption:brandWhatsAppText(body,1024)});
  }
  throw new ReceiptNotSubmitted("Unsupported receipt channel");
}

Deno.serve(async (req) => {
  try {
    const denied = assertWorkerSecret(req);
    if (denied) return denied;

    const body = req.method === "POST" ? await req.json().catch(() => ({})) : {};
    const documentId = body.document_id as string | undefined;
    const limit = Math.min(100, Math.max(1, Number(body.limit ?? 50) || 50));
    const localStub = allowLocalChannelStub();
    const supabase = serviceClient();

    const available = {sms:!!getSmsGatewayConfig(),email:!!getEmailSendConfig(),whatsapp:!!getWhatsAppCloudConfig()};
    let wahaConfig: WahaReceiptConfig | null = null;
    let wahaStatus: string = "disabled";
    try {
      wahaConfig = readWahaReceiptConfig(key=>Deno.env.get(key));
      if (wahaConfig) wahaStatus = "configured";
    } catch { wahaStatus = "configuration_invalid"; }
    const hasAnyChannelSecret = Object.values(available).some(Boolean);

    const pdfResults: {
      document_id: string;
      artifact_id: string;
      storage_path: string;
    }[] = [];
    const pdfErrors: { document_id: string; error: string }[] = [];

    if (documentId) {
      const art = await generateAndStorePdf(supabase, documentId);
      pdfResults.push({
        document_id: documentId,
        artifact_id: art.artifactId,
        storage_path: art.storagePath,
      });
    } else {
      const { data: needing, error: needErr } = await supabase.rpc(
        "list_receipt_documents_needing_pdf",
        { p_limit: Math.min(limit, 20) },
      );
      if (needErr) return jsonErr(needErr.message, 400);
      for (const row of needing ?? []) {
        const id = (row as { document_id: string }).document_id;
        try {
          const art = await generateAndStorePdf(supabase, id);
          pdfResults.push({
            document_id: id,
            artifact_id: art.artifactId,
            storage_path: art.storagePath,
          });
        } catch (e) {
          pdfErrors.push({ document_id: id, error: String(e) });
          console.error(`receipt PDF failed for ${id}:`, e);
        }
      }
    }

    // Local stub: RPC marks sent without HTTP (localhost only).
    if (!hasAnyChannelSecret && localStub && wahaStatus === "disabled") {
      const { data, error } = await supabase.rpc(
        "process_receipt_outbox_batch",
        { p_limit: limit, p_stub_success: true },
      );
      if (error) return jsonErr(error.message, 400);
      return jsonOk({
        pdfs: pdfResults,
        pdf_errors: pdfErrors.length ? pdfErrors : undefined,
        channels_processed: data,
        stub: true,
        fiscal: false,
      });
    }

    // PDF generation is independent of channel availability. Unconfigured
    // channels stay queued; no fake submission and no attempt is consumed.
    // One WAHA attempt per invocation. Independent of legacy channel draining.
    if (wahaConfig) {
      try {
        wahaStatus = await runWahaReceiptWorker(wahaConfig,
          (name,args,signal)=>supabase.rpc(name,args).abortSignal(signal),
          (claim,max)=>readBoundedReceipt(claim,max,Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,fetch),
          fetch);
      } catch { wahaStatus = "reconciliation_required"; }
    }
    const channels = await drainReceiptChannels(
      (name,args)=>supabase.rpc(name,args),available,row=>sendOutboxChannel(supabase,row),limit,
    );
    return jsonOk({
      pdfs: pdfResults,
      pdf_errors: pdfErrors.length ? pdfErrors : undefined,
      channels,
      available_channels: available,
      waha_receipt: wahaStatus,
      stub: false,
      fiscal: false,
    });
  } catch (e) {
    return jsonErr(String(e), 500);
  }
});
