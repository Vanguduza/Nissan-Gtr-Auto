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
    return createWahaWebhookHandler({ ...binding, key }, sink);
  } catch {
    return unavailable;
  }
}
Deno.serve(handler());
