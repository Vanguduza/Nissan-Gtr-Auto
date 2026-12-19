/**
 * Paynow webhook / result settle.
 * Verify inbound hash with the persisted settlement currency merchant key.
 * Local unverified settle: PAYNOW_ALLOW_UNVERIFIED_LOCAL=1 only when key unset.
 * Does not trust webhook allocations for AR — ledger uses DB intent amount.
 *
 * Paynow posts application/x-www-form-urlencoded to resulturl with hash in body.
 * https://developers.paynow.co.zw/docs/paynow/status_update/
 * https://developers.paynow.co.zw/docs/paynow/validating_hash/
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  isLocalUnverifiedAllowed,
  isPaynowFailureStatus,
  isPaynowSuccessStatus,
  jsonResponse,
  pollPaynowStatusRaw,
  sha256Hex,
  samePaymentAmount,
  verifyPaynowMessageHash,
} from "../_shared/payment_edge.ts";
import { PAYNOW_CURRENCIES, paynowMerchant, paynowSettlement, type PaynowCurrency } from "../_shared/paynow_currency.ts";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";

function adminClient() {
  return createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
}
async function reconcile() {
  const db = adminClient();
  const now = new Date();
  const {error: staleError} = await db.from("paynow_provider_sessions").update({state:"uncertain",updated_at:now.toISOString()})
    .eq("state","initiating").lt("created_at",new Date(now.getTime()-15*60_000).toISOString());
  if (staleError) return jsonResponse({error:"Could not quarantine stale initiation"},503);
  const {data: sessions,error} = await db.from("paynow_provider_sessions")
    .select("intent_id,currency,poll_url").in("state",["ready","uncertain"])
    .not("poll_url","is",null).lte("next_check_at",now.toISOString()).order("next_check_at").limit(10);
  if (error) return jsonResponse({error:"Paynow recovery query failed"},503);
  let resolved=0,pending=0,failed=0,review=0;
  for (const session of sessions??[]) {
    const merchant=paynowMerchant(session.currency);
    let polledStatus="";
    let expiredCreated=false;
    try {
      if (!merchant || !session.poll_url) throw new Error("Merchant or poll missing");
      const result=await pollPaynowStatusRaw(session.poll_url,merchant.integrationKey);
      polledStatus=(result.fields.status??"").trim();
      const response=await handleCallback(result.raw,true,session.intent_id);
      const body=await response.json();
      if (!response.ok) throw new Error("Reconciliation not confirmed");
      if (body.ignored && polledStatus.toLowerCase()==="created") {
        const {data:intent}=await db.from("paynow_payment_intents")
          .select("id,external_ref,status,commerce_order_id,payment_entry_id")
          .eq("id",session.intent_id).maybeSingle();
        if (intent && intent.status==="pending" && !intent.payment_entry_id && intent.commerce_order_id) {
          const {data:order}=await db.from("commerce_orders")
            .select("id,state,reservation_expires_at,settled_payment_entry_id,finalized_at")
            .eq("id",intent.commerce_order_id).maybeSingle();
          if (order && !order.settled_payment_entry_id && !order.finalized_at &&
              ["awaiting_payment","payment_processing","payment_failed"].includes(order.state) &&
              order.reservation_expires_at && Date.parse(order.reservation_expires_at)<=now.getTime()) {
            const {error:closeErr}=await db.from("paynow_provider_sessions").update({
              state:"terminal",
              last_status:"Cancelled",
              provider_ref:result.fields.paynowreference??null,
              updated_at:now.toISOString(),
            }).eq("intent_id",session.intent_id);
            if (closeErr) throw new Error("Could not close expired Created session");
            const {error:failErr}=await db.rpc("mark_paynow_settled",{
              p_external_ref:intent.external_ref,
              p_payload_hash:await sha256Hex(`paynow-created-ttl-expired:${session.intent_id}`),
              p_provider_ref:result.fields.paynowreference??null,
              p_allocations:null,
              p_settlement_currency:null,
              p_settlement_amount:null,
              p_settlement_exchange_rate:null,
              p_success:false,
              p_failure_reason:"Paynow hosted checkout expired without payment submission (Created)",
            });
            if (failErr) throw new Error("Could not expire Created Paynow intent");
            await db.rpc("expire_commerce_checkouts");
            expiredCreated=true;
            resolved++;
          }
        }
      }
      if (!expiredCreated) {
        if (body.ignored) pending++; else if (body.review) review++; else resolved++;
      }
    } catch { failed++; }
    if (!expiredCreated) {
      const {error: updated} = await db.from("paynow_provider_sessions").update({
        next_check_at:new Date(now.getTime()+5*60_000).toISOString(),
        ...(polledStatus?{last_status:polledStatus}:{}),
      }).eq("intent_id",session.intent_id).in("state",["ready","uncertain"]);
      if (updated) return jsonResponse({error:"Paynow recovery schedule update failed"},503);
    }
  }
  return jsonResponse({stub:false,checked:(sessions??[]).length,resolved,pending,failed,review});
}

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return jsonResponse({error:"POST required"},405);
  if (req.headers.has("x-worker-secret")) {
    const denied=assertWorkerSecret(req); if (denied) return denied;
    try {
      const body=await req.json();
      if (body?.reconcile!==true) return jsonResponse({error:"Unknown Paynow worker request"},400);
      return await reconcile();
    } catch {return jsonResponse({error:"Paynow recovery failed"},500);}
  }
  return handleCallback(await req.text());
}
async function handleCallback(raw: string, alreadyPolled=false, expectedIntentId?: string): Promise<Response> {
  try {
    const merchants = PAYNOW_CURRENCIES.flatMap(currency => {
      const merchant = paynowMerchant(currency);
      return merchant ? [{ currency, ...merchant }] : [];
    });
    const localUnverified = !merchants.length && isLocalUnverifiedAllowed("PAYNOW_ALLOW_UNVERIFIED_LOCAL");
    let verifiedCurrency: PaynowCurrency | null = null;

    let fields: Record<string, string> = {};

    if (!merchants.length) {
      if (!localUnverified) {
        return jsonResponse(
          {
            error:
              "Paynow merchant configuration unavailable — refuse settle",
          },
          401,
        );
      }
      console.warn(
        "paynow-webhook: unverified local stub (PAYNOW_ALLOW_UNVERIFIED_LOCAL=1)",
      );
      try {
        const parsed = JSON.parse(raw || "{}") as Record<string, unknown>;
        for (const [k, v] of Object.entries(parsed)) {
          fields[k.toLowerCase()] = v == null ? "" : String(v);
        }
      } catch {
        for (const part of (raw || "").split("&")) {
          const eq = part.indexOf("=");
          if (eq === -1) continue;
          const k = decodeURIComponent(part.slice(0, eq).replace(/\+/g, " "));
          const v = decodeURIComponent(part.slice(eq + 1).replace(/\+/g, " "));
          fields[k.toLowerCase()] = v;
        }
      }
    } else {
      const matches = [];
      for (const merchant of merchants) {
        const verified = await verifyPaynowMessageHash(raw, merchant.integrationKey);
        if (verified.ok) matches.push({ merchant, fields: verified.fields });
      }
      if (matches.length !== 1) return jsonResponse({ error: "invalid or ambiguous Paynow hash" }, 401);
      const { merchant, fields: verifiedFields } = matches[0];
      verifiedCurrency = merchant.currency;
      const key = merchant.integrationKey;
      fields = verifiedFields;


    }

    const external_ref =
      fields.reference?.trim() || fields.external_ref?.trim() || "";
    let status = fields.status ?? "";
    const supabase = adminClient();
    let intentId: string | null = null;
    if (!localUnverified) {
      // Pending callbacks do not authorize any ledger effects. Terminal events must bind to a durable session.
      const important = isPaynowSuccessStatus(status) || isPaynowFailureStatus(status);
      if (!important) return jsonResponse({ok:true,ignored:true,status,reason:"non-terminal Paynow status"});
      if (!external_ref || !fields.paynowreference) return jsonResponse({error:"Paynow transaction identity required"},400);
      const {data:intent,error: lookupError} = await supabase.from("paynow_payment_intents")
        .select("id,amount,currency,settlement_currency,settlement_amount,status").eq("external_ref",external_ref).maybeSingle();
      const settlement=intent&&paynowSettlement(intent);
      if (lookupError || !intent || !settlement || (expectedIntentId && intent.id!==expectedIntentId)) {
        return jsonResponse({error:"Paynow intent lookup failed"},409);
      }
      if (verifiedCurrency!==settlement.currency || !samePaymentAmount(fields.amount,settlement.amount)) {
        return jsonResponse({error:"Paynow currency or amount mismatch; reconcile transaction"},409);
      }
      intentId=intent.id;
      const {data:session,error:sessionError}=await supabase.from("paynow_provider_sessions")
        .select("currency,amount,poll_url,provider_ref,state").eq("intent_id",intentId).maybeSingle();
      if (sessionError || !session || session.currency!==settlement.currency || !samePaymentAmount(session.amount,settlement.amount) ||
          (session.provider_ref && session.provider_ref!==fields.paynowreference)) {
        return jsonResponse({error:"Paynow provider session identity mismatch"},409);
      }
      const pollUrl=session.poll_url || fields.pollurl?.trim();
      if (!pollUrl || (session.poll_url && fields.pollurl && new URL(session.poll_url).href!==new URL(fields.pollurl).href)) {
        return jsonResponse({error:"Paynow polling reference missing or mismatched"},409);
      }
      if (!alreadyPolled) {
        try {
          const merchant=paynowMerchant(settlement.currency)!;
          const {fields: polled}=await pollPaynowStatusRaw(pollUrl,merchant.integrationKey);
          if (polled.reference!==fields.reference || polled.paynowreference!==fields.paynowreference ||
              !samePaymentAmount(polled.amount,settlement.amount) || !polled.status) {
            return jsonResponse({error:"Paynow poll transaction identity mismatch"},409);
          }
          fields={...fields,...polled}; status=fields.status;
        } catch {return jsonResponse({error:"Paynow poll confirmation unavailable"},502);}
      }
      const {error:bound}=await supabase.from("paynow_provider_sessions").update({poll_url:pollUrl,provider_ref:fields.paynowreference,last_status:status,updated_at:new Date().toISOString()}).eq("intent_id",intentId);
      if (bound) return jsonResponse({error:"Paynow session update unavailable"},503);
      if (["refunded","disputed"].includes(status.trim().toLowerCase())) {
        const {error:review}=await supabase.from("paynow_provider_sessions").update({state:"review"}).eq("intent_id",intentId);
        if (review) return jsonResponse({error:"Paynow review registration failed"},503);
        return jsonResponse({ok:true,review:true,status});
      }
    }
    const success = localUnverified
      ? fields.success !== "false" && status.toLowerCase() !== "failed"
      : isPaynowSuccessStatus(status);
    const failed = !localUnverified && isPaynowFailureStatus(status);

    // Intermediate (Created/Sent) — ack without settling.
    if (!localUnverified && !success && !failed) {
      return jsonResponse({
        ok: true,
        ignored: true,
        status,
        reason: "non-terminal Paynow status",
      });
    }

    const payload_hash = await sha256Hex(raw);

    if (!external_ref) {
      return jsonResponse({ error: "reference (external_ref) required" }, 400);
    }

    const { data, error } = await supabase.rpc("mark_paynow_settled", {
      p_external_ref: external_ref,
      p_payload_hash: payload_hash,
      p_provider_ref: fields.paynowreference ?? fields.provider_ref ?? null,
      p_allocations: null,
      p_settlement_currency: null,
      p_settlement_amount: null,
      p_settlement_exchange_rate: null,
      p_success: success,
      p_failure_reason: failed
        ? `Paynow status: ${status}`
        : fields.failure_reason ?? null,
    });

    if (error) {
      return jsonResponse({ error: error.message }, 400);
    }

    if (intentId) {
      const {error:closed}=await supabase.from("paynow_provider_sessions").update({state:"terminal",last_status:status,updated_at:new Date().toISOString()}).eq("intent_id",intentId);
      if (closed) return jsonResponse({error:"Payment recorded; session reconciliation required"},503);
    }
    return jsonResponse({
      ok: true,
      result: data,
      stub: localUnverified,
      unverified_local: localUnverified,
    });
  } catch (e) {
    return jsonResponse({ error: "Paynow callback could not be processed" }, 500);
  }
}
