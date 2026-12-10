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
  pollPaynowStatus,
  sha256Hex,
  samePaymentAmount,
  verifyPaynowMessageHash,
} from "../_shared/payment_edge.ts";
import { PAYNOW_CURRENCIES, paynowMerchant, paynowSettlement, type PaynowCurrency } from "../_shared/paynow_currency.ts";

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return jsonResponse({error:"POST required"},405);
  try {
    const raw = await req.text();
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

      // Optional confirm via pollurl when present (recommended by Paynow docs).
      const pollurl = fields.pollurl?.trim();
      if (pollurl) {
        try {
          const polled = await pollPaynowStatus(pollurl, key);
          if (polled.reference !== fields.reference ||
              polled.paynowreference !== fields.paynowreference ||
              !samePaymentAmount(polled.amount,fields.amount) || !polled.status) {
            return jsonResponse({error:"Paynow poll transaction identity mismatch"},409);
          }
          fields = { ...fields, ...polled };
        } catch (pollErr) {
          // Do not settle an important update when its supplied poll cannot confirm it.
          return jsonResponse({error:"Paynow poll confirmation unavailable"},502);
        }
      }
    }

    const external_ref =
      fields.reference?.trim() || fields.external_ref?.trim() || "";
    const status = fields.status ?? "";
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

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    if (!localUnverified) {
      const { data: intent, error: lookupError } = await supabase
        .from("paynow_payment_intents").select("amount,currency,settlement_currency,settlement_amount").eq("external_ref",external_ref).maybeSingle();
      const settlement = intent && paynowSettlement(intent);
      if (lookupError || !settlement) return jsonResponse({error:"Paynow intent lookup failed"},409);
      if (verifiedCurrency !== settlement.currency) return jsonResponse({error:"Paynow merchant currency mismatch"},409);
      if (!samePaymentAmount(fields.amount,settlement.amount)) {
        return jsonResponse({error:"Paynow payment amount mismatch; reconcile transaction"},409);
      }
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

    return jsonResponse({
      ok: true,
      result: data,
      stub: localUnverified,
      unverified_local: localUnverified,
    });
  } catch (e) {
    return jsonResponse({ error: String(e) }, 500);
  }
}
