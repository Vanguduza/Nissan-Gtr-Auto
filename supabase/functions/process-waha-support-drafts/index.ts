import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { runWahaSupportWorker } from "../_shared/waha_support_worker.ts";
import { validWahaIdentity } from "../_shared/waha_identity.ts";

// Review-only worker; no send operation or WAHA credentials are needed.
const reply = (status: number, value: string) =>
  Response.json({ status: value }, {
    status,
    headers: { "Cache-Control": "no-store" },
  });
Deno.serve(async (request) => {
  if (request.method !== "POST") return reply(405, "method_not_allowed");
  if (Deno.env.get("WAHA_SUPPORT_DRAFTS_ENABLED") !== "true") {
    return reply(503, "disabled");
  }
  if (!Deno.env.get("WORKER_SHARED_SECRET")?.trim()) {
    return reply(401, "unauthorized");
  }
  const unauthorized = assertWorkerSecret(request);
  if (unauthorized) return unauthorized;
  const binding = {
    session: Deno.env.get("WAHA_SESSION") ?? "",
    accountId: Deno.env.get("WAHA_ACCOUNT_ID") ?? "",
    generation: Number(Deno.env.get("WAHA_ACCOUNT_GENERATION")),
  };
  if (
    !validWahaIdentity(binding) || !Number.isSafeInteger(binding.generation) ||
    binding.generation < 1
  ) return reply(503, "configuration_invalid");
  const url = Deno.env.get("SUPABASE_URL"),
    key = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY");
  if (!url || !key) return reply(503, "configuration_invalid");
  try {
    const db = createClient(url, key, {
      auth: { persistSession: false, autoRefreshToken: false },
    });
    const result = await runWahaSupportWorker(
      binding,
      (name, args, signal) => db.rpc(name, args).abortSignal(signal),
      async (query, limit, signal) => {
        const { data, error } = await db.rpc(
          "list_public_storefront_products",
          { p_query: query, p_limit: limit },
        ).abortSignal(signal);
        if (error) throw Error("Public lookup unavailable");
        return data;
      },
    );
    return reply(200, result);
  } catch {
    return reply(503, "review_required");
  }
});
