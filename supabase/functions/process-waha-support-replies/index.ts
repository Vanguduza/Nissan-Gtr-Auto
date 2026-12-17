import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { validWahaIdentity } from "../_shared/waha_identity.ts";
import { runWahaReplyWorker } from "../_shared/waha_reply_worker.ts";

const reply = (status: number, value: string) =>
  Response.json({ status: value }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });

Deno.serve(async (request) => {
  if (request.method !== "POST") return reply(405, "method_not_allowed");
  if (Deno.env.get("WAHA_SUPPORT_REPLIES_ENABLED") !== "true") {
    return reply(503, "disabled");
  }
  if (!Deno.env.get("WORKER_SHARED_SECRET")?.trim()) {
    return reply(401, "unauthorized");
  }
  const unauthorized = assertWorkerSecret(request);
  if (unauthorized) return unauthorized;
  const config = {
    origin: Deno.env.get("WAHA_ORIGIN") ?? "",
    apiKey: Deno.env.get("WAHA_API_KEY") ?? "",
    session: Deno.env.get("WAHA_SESSION") ?? "",
    accountId: Deno.env.get("WAHA_ACCOUNT_ID") ?? "",
  };
  const generation = Number(Deno.env.get("WAHA_ACCOUNT_GENERATION"));
  const url = Deno.env.get("SUPABASE_URL");
  const key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (
    !validWahaIdentity(config) || !Number.isSafeInteger(generation) ||
    generation < 1 || !url || !key || !config.origin || !config.apiKey
  ) return reply(503, "configuration_invalid");

  try {
    const db = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const result = await runWahaReplyWorker(
      config,
      generation,
      (name, args, signal) => db.rpc(name, args).abortSignal(signal),
      fetch,
    );
    return reply(200, result);
  } catch {
    return reply(503, "review_required");
  }
});
