/**
 * Durable SMS/official WhatsApp outbox. A provider receipt is submission, not
 * carrier delivery. Ambiguous sends are held for explicit reconciliation.
 * Missing WhatsApp configuration falls back to the configured SMS channel.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import {
  allowLocalChannelStub,
  jsonErr,
  jsonOk,
} from "../_shared/channel_env.ts";
import { getSmsGatewayConfig, sendSms } from "../_shared/sms_gateway.ts";
import { getWhatsAppCloudConfig, sendWhatsAppText } from "../_shared/whatsapp_cloud.ts";
import {
  brandSmsText,
  brandWhatsAppText,
} from "../_shared/message_branding.ts";

import { drain } from "./drain.ts";

Deno.serve(async (req) => {
  try {
    const denied = assertWorkerSecret(req);
    if (denied) return denied;

    if (req.method !== "POST") return jsonErr("POST required",405);
    const body = await req.json().catch(() => ({}));
    const limit = Math.min(100, Math.max(1, Math.floor(Number(body?.limit ?? 50) || 50)));
    const localStub = allowLocalChannelStub();
    const smsCfg = getSmsGatewayConfig();
    const waCfg = getWhatsAppCloudConfig();

    if (!smsCfg && !waCfg) {
      if (!localStub) {
        return jsonErr(
          "SMS_GATEWAY_API_KEY unset — refuse (set WORKER_ALLOW_UNVERIFIED_LOCAL=1 with WORKER_SHARED_SECRET unset for local stub only)",
          503,
        );
      }
      console.warn(
        "process-sms-outbox: SMS_GATEWAY_API_KEY unset — local stub drain",
      );
      const supabase = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
      );
      const stubSuccess = body?.stub_success !== false;
      const { data, error } = await supabase.rpc("drain_sms_outbox_batch", {
        p_limit: limit,
        p_stub_success: stubSuccess,
      });
      if (error) return jsonErr(error.message, 400);
      return jsonOk({ drained: data, stub: true });
    }

    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,
    );

    const result=await drain(
      (name,args)=>supabase.rpc(name,args),
      smsCfg?row=>sendSms(smsCfg,row.phone_e164,brandSmsText(row.body)):null,
      waCfg?row=>sendWhatsAppText(waCfg,row.phone_e164,brandWhatsAppText(row.body)):null,
      limit,
    );
    return jsonOk(result);
  } catch {
    return jsonErr("Outbox processing not confirmed; reconciliation required",500);
  }
});
