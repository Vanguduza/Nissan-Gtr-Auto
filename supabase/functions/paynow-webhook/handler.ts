/**
 * Paynow webhook / result settle.
 * Env: PAYNOW_INTEGRATION_KEY — verify inbound field hash (not stub prefix).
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

export async function handle(req: Request): Promise<Response> {
  if (req.method !== "POST") return jsonResponse({error:"POST required"},405);
  try {
    const raw = await req.text();
    const key = Deno.env.get("PAYNOW_INTEGRATION_KEY")?.trim();
    const localUnverified =
      !key && isLocalUnverifiedAllowed("PAYNOW_ALLOW_UNVERIFIED_LOCAL");

    let fields: Record<string, string> = {};

    if (!key) {
      if (!localUnverified) {
        return jsonResponse(
          {
            error:
              "PAYNOW_INTEGRATION_KEY unset — refuse settle (set PAYNOW_ALLOW_UNVERIFIED_LOCAL=1 for local stub only)",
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
      const verified = await verifyPaynowMessageHash(raw, key);
      if (!verified.ok) {
        return jsonResponse({ error: "invalid or missing Paynow hash" }, 401);
      }
      fields = verified.fields;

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

    if (!localUnverified && success) {
      const { data: intent, error: lookupError } = await supabase
        .from("paynow_payment_intents").select("amount").eq("external_ref",external_ref).maybeSingle();
      if (lookupError || !intent) return jsonResponse({error:"Paynow intent lookup failed"},409);
      if (!samePaymentAmount(fields.amount,intent.amount)) {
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
