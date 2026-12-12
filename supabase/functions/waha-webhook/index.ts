import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { createWahaInboxSink } from "../_shared/waha_inbox_sink.ts";
import { createWahaWebhookHandler } from "../_shared/waha_ingress.ts";
import { validWahaIdentity } from "../_shared/waha_identity.ts";

// Separate from the Meta webhook. Disabled unless explicitly configured.
function handler(): (request: Request) => Promise<Response> {
  const unavailable = async () =>
    new Response(null, {
      status: 503,
      headers: { "Cache-Control": "no-store" },
    });
  if (Deno.env.get("WAHA_WEBHOOK_ENABLED") !== "true") return unavailable;
  const key = Deno.env.get("WAHA_WEBHOOK_HMAC_KEY") ?? "";
  const binding = {
    session: Deno.env.get("WAHA_SESSION") ?? "",
    accountId: Deno.env.get("WAHA_ACCOUNT_ID") ?? "",
    generation: Number(Deno.env.get("WAHA_ACCOUNT_GENERATION")),
  };
  const url = Deno.env.get("SUPABASE_URL");
  const serviceKey = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (
    key.length < 32 || !validWahaIdentity(binding) ||
    !Number.isSafeInteger(binding.generation) || binding.generation < 1 ||
    !url || !serviceKey
  ) return unavailable;
  try {
    const db = createClient(url, serviceKey, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const sink = createWahaInboxSink(
      binding,
      (args, signal) =>
        db.rpc("ingest_gtr_waha_event", args).abortSignal(signal),
    );
    return createWahaWebhookHandler(
      { ...binding, key },
      async (event, signal) => {
        if (event.kind !== "inbound") return await sink(event, signal);
        const text = event.text.trim();
        if (!/^gtr\s+link(?:\s|$)/i.test(text)) {
          return await sink(event, signal);
        }
        const code = /^gtr\s+link\s+([0-9a-f]{32})$/i.exec(text)?.[1];
        if (!code) {
          return "duplicate";
        }

        // Link proofs use their own restricted RPC. Keep the code out of the
        // conversation inbox, support drafts and database request body.
        const bytes = new Uint8Array(
          await crypto.subtle.digest(
            "SHA-256",
            new TextEncoder().encode(code.toLowerCase()),
          ),
        );
        const hash = Array.from(
          bytes,
          (byte) => byte.toString(16).padStart(2, "0"),
        ).join("");
        const { data, error } = await db.rpc(
          "record_gtr_waha_customer_link_proof",
          {
            p_session: binding.session,
            p_account_id: binding.accountId,
            p_generation: binding.generation,
            p_sender: event.sender,
            p_event_key: event.key,
            p_code_hash: hash,
          },
        ).abortSignal(signal);
        if (error) {
          throw Error("Link proof could not be stored");
        }
        return data === true ? "stored" : "duplicate";
      },
    );
  } catch {
    return unavailable;
  }
}
Deno.serve(handler());
