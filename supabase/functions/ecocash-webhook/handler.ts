/**
 * EcoCash webhook / settle — calls mark_ecocash_settled (idempotent).
 * ECOCASH_WEBHOOK_SECRET required outside explicit local development.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  corsHeaders,
  isEcocashSuccessStatus,
  isLocalUnverifiedAllowed,
  isProviderFailureStatus,
  jsonResponse,
  timingSafeEqualStr,
} from "../_shared/payment_edge.ts";

async function sha256Hex(text: string): Promise<string> {
  const data = new TextEncoder().encode(text);
  const hash = await crypto.subtle.digest("SHA-256", data);
  return [...new Uint8Array(hash)]
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

export async function handle(req: Request): Promise<Response> {
  const cors = corsHeaders(req);
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }
  if (req.method !== "POST") return jsonResponse({error:"POST required"},405,cors);

  try {
    const raw = await req.text();
    const secret = Deno.env.get("ECOCASH_WEBHOOK_SECRET")?.trim();
    if (secret) {
      const sig =
        req.headers.get("x-ecocash-signature") ||
        req.headers.get("X-EcoCash-Signature") ||
        "";
      if (!timingSafeEqualStr(sig, secret)) {
        return jsonResponse({ error: "invalid signature" }, 401, cors);
      }
    } else if (!isLocalUnverifiedAllowed("ECOCASH_ALLOW_UNVERIFIED_LOCAL")) {
      return jsonResponse(
        {
          error:
            "ECOCASH_WEBHOOK_SECRET required (or ECOCASH_ALLOW_UNVERIFIED_LOCAL=1)",
        },
        503,
        cors,
      );
    }

    let body: Record<string, unknown> = {};
    try {
      body = raw ? JSON.parse(raw) : {};
    } catch {
      return jsonResponse({ error: "JSON body required" }, 422, cors);
    }

    const externalRef = String(
      body.sourceReference ||
        body.source_reference ||
        body.external_ref ||
        body.merchantReference ||
        "",
    ).trim();
    const status = String(
      body.transactionStatus || body.status || body.paymentStatus || "",
    ).toLowerCase();
    const success = isEcocashSuccessStatus(status);
    const failed = isProviderFailureStatus(status);
    const providerRef = String(
      body.ecocashReference ||
        body.transactionReference ||
        body.reference ||
        "",
    ) || null;

    if (!externalRef) {
      return jsonResponse({ error: "sourceReference / external_ref required" }, 422, cors);
    }

    if (!success && !failed) {
      return jsonResponse({ok:true,ignored:true,status,reason:"non-terminal or unknown EcoCash status"},200,cors);
    }

    const payloadHash = await sha256Hex(raw || externalRef + status);
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const { data, error } = await supabase.rpc("mark_ecocash_settled", {
      p_external_ref: externalRef,
      p_payload_hash: payloadHash,
      p_provider_ref: providerRef,
      // Allocation comes from the stored payment intent, never a callback.
      p_allocations: null,
      p_success: success,
      p_failure_reason: success ? null : status || "failed",
    });

    if (error) {
      return jsonResponse({ error: error.message }, 400, cors);
    }

    return jsonResponse(
      { ok: true, intent_or_payment_id: data, status: success ? "settled" : "failed" },
      200,
      cors,
    );
  } catch (e) {
    console.error("ecocash-webhook", e);
    return jsonResponse(
      { error: e instanceof Error ? e.message : "webhook failed" },
      500,
      cors,
    );
  }
}
