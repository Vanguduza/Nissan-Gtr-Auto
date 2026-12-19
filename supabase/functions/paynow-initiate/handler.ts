/**
 * Paynow initiate — currency-specific merchant selected from persisted settlement.
 * Staff JWT → create_paynow_intent; customer JWT + commerce_order_id (legacy sales_invoice_id also accepted) →
 * create_customer_paynow_intent. Settle stays webhook.
 * Local stub without secrets: PAYNOW_ALLOW_UNVERIFIED_LOCAL=1
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "npm:@supabase/supabase-js@2";
import {
  corsHeaders,
  defaultWebhookUrl,
  formatMoney2,
  initiatePaynowTransaction,
  isPaynowFailureStatus,
  isPaynowSuccessStatus,
  PaynowInitiationRejected,
  pollPaynowStatusRaw,
  sha256Hex,
  isLocalUnverifiedAllowed,
  jsonResponse,
  mergeRedirectMetadata,
  requireBearerJwt,
  stubCheckoutUrl,
} from "../_shared/payment_edge.ts";
import { PAYNOW_CURRENCIES, paynowMerchant, paynowSettlement } from "../_shared/paynow_currency.ts";
import {
  encodeMobileExpressRequest,
  type MobileMethod,
} from "../_shared/paynow_express_protocol.ts";
import {
  mobileExpressTransport,
  type MobileTransport,
  sendMobileExpress,
} from "../_shared/paynow_express_transport.ts";

function runtimeClient(){return createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!,{auth:{persistSession:false,autoRefreshToken:false}});}

export async function handle(req: Request): Promise<Response> {
  const cors = {...corsHeaders(req),"Cache-Control":"no-store"};
  if (req.method === "OPTIONS") {
    return new Response("ok", { headers: cors });
  }
  if (req.method !== "POST") return jsonResponse({error:"POST required"},405,cors);

  try {
    const authHeader = requireBearerJwt(req);
    if (!authHeader) {
      return jsonResponse(
        { error: "Authorization Bearer JWT required" },
        401,
        cors,
      );
    }

    const secretsMissing = !PAYNOW_CURRENCIES.some(c => paynowMerchant(c));
    const localStub = secretsMissing && isLocalUnverifiedAllowed("PAYNOW_ALLOW_UNVERIFIED_LOCAL");
    if (secretsMissing && !localStub) {
      return jsonResponse({ error: "Paynow merchant configuration unavailable" }, 503, cors);
    }

    const body = await req.json();
    if (body && typeof body === "object" && body.action === "cancel_unpaid_order") {
      const orderId = typeof body.commerce_order_id === "string"
        ? body.commerce_order_id.trim()
        : "";
      if (!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(orderId)) {
        return jsonResponse({ error: "Valid commerce_order_id required" }, 400, cors);
      }
      const supabase = createClient(
        Deno.env.get("SUPABASE_URL")!,
        Deno.env.get("SUPABASE_ANON_KEY")!,
        { global: { headers: { Authorization: authHeader } } },
      );
      const first = await supabase.rpc("cancel_customer_commerce_order", {
        p_order_id: orderId,
      });
      if (first.error) {
        return jsonResponse({ error: first.error.message }, 400, cors);
      }
      const firstData = (first.data ?? {}) as Record<string, unknown>;
      if (firstData.ok === true) {
        return jsonResponse(
          { ok: true, state: String(firstData.state ?? "cancelled"), order_id: orderId },
          200,
          cors,
        );
      }
      if (firstData.state === "paid") {
        return jsonResponse(
          { ok: false, state: "paid", error: "This order has already been paid.", order_id: orderId },
          409,
          cors,
        );
      }
      if (firstData.state !== "provider_check_required") {
        return jsonResponse(
          { ok: false, state: String(firstData.state ?? "blocked"), error: "Order cannot be cancelled right now.", order_id: orderId },
          409,
          cors,
        );
      }

      const admin = runtimeClient();
      const { data: intents, error: intentsErr } = await admin
        .from("paynow_payment_intents")
        .select("id, external_ref, amount, currency, settlement_currency, settlement_amount, status, payment_entry_id")
        .eq("commerce_order_id", orderId)
        .in("status", ["pending", "authorized"]);
      if (intentsErr) {
        return jsonResponse({ error: "Could not inspect active Paynow intents" }, 503, cors);
      }

      for (const intent of intents ?? []) {
        const { data: session, error: sessionErr } = await admin
          .from("paynow_provider_sessions")
          .select("intent_id, state, checkout_mode, poll_url, currency, amount, last_status")
          .eq("intent_id", intent.id)
          .maybeSingle();
        if (sessionErr) {
          return jsonResponse({ error: "Could not inspect Paynow session" }, 503, cors);
        }

        if (session?.poll_url) {
          const settlement = paynowSettlement(intent);
          const merchant = settlement ? paynowMerchant(settlement.currency) : null;
          let pStatus = "";
          let pRef: string | null = null;
          let rawPoll = "";
          if (!merchant) {
            if (isLocalUnverifiedAllowed("PAYNOW_ALLOW_UNVERIFIED_LOCAL")) {
              pStatus = "Created";
              pRef = null;
              rawPoll = "status=Created";
            } else {
              return jsonResponse({ error: "Paynow merchant configuration unavailable" }, 503, cors);
            }
          } else {
            try {
              const polled = await pollPaynowStatusRaw(session.poll_url, merchant.integrationKey);
              pStatus = (polled.fields.status ?? "").trim();
              pRef = polled.fields.paynowreference ?? null;
              rawPoll = polled.raw;
            } catch {
              return jsonResponse(
                { ok: false, state: "uncertain", error: "Could not confirm payment status with Paynow right now; please try again.", order_id: orderId },
                502,
                cors,
              );
            }
          }

          if (isPaynowSuccessStatus(pStatus)) {
            const { error: settleErr } = await admin.rpc("mark_paynow_settled", {
              p_external_ref: intent.external_ref,
              p_payload_hash: await sha256Hex(rawPoll),
              p_provider_ref: pRef,
              p_allocations: null,
              p_settlement_currency: null,
              p_settlement_amount: null,
              p_settlement_exchange_rate: null,
              p_success: true,
              p_failure_reason: null,
            });
            if (settleErr) {
              return jsonResponse(
                { ok: false, state: "uncertain", error: "Paynow reported payment received; reconciliation in progress.", order_id: orderId },
                502,
                cors,
              );
            }
            await admin
              .from("paynow_provider_sessions")
              .update({
                state: "terminal",
                last_status: pStatus,
                provider_ref: pRef,
                updated_at: new Date().toISOString(),
              })
              .eq("intent_id", intent.id);
            return jsonResponse(
              { ok: false, state: "paid", error: "This order has already been paid on Paynow.", order_id: orderId },
              409,
              cors,
            );
          }

          if (pStatus.toLowerCase() === "created" || isPaynowFailureStatus(pStatus)) {
            const { error: sessUpdateErr } = await admin
              .from("paynow_provider_sessions")
              .update({
                state: "terminal",
                last_status: "Cancelled",
                provider_ref: pRef,
                updated_at: new Date().toISOString(),
              })
              .eq("intent_id", intent.id);
            if (sessUpdateErr) {
              return jsonResponse({ error: "Could not close Paynow session" }, 503, cors);
            }
            const { error: failErr } = await admin.rpc("mark_paynow_settled", {
              p_external_ref: intent.external_ref,
              p_payload_hash: await sha256Hex(`paynow-customer-cancel:${intent.id}`),
              p_provider_ref: pRef,
              p_allocations: null,
              p_settlement_currency: null,
              p_settlement_amount: null,
              p_settlement_exchange_rate: null,
              p_success: false,
              p_failure_reason: "Cancelled by customer before Paynow payment submission",
            });
            if (failErr) {
              return jsonResponse({ ok: false, error: failErr.message, order_id: orderId }, 409, cors);
            }
          } else {
            await admin
              .from("paynow_provider_sessions")
              .update({
                last_status: pStatus || session.last_status,
                updated_at: new Date().toISOString(),
              })
              .eq("intent_id", intent.id);
            return jsonResponse(
              {
                ok: false,
                state: "in_flight",
                error: "A Paynow payment prompt is still awaiting confirmation on your phone. Decline or complete it before editing your cart.",
                order_id: orderId,
              },
              409,
              cors,
            );
          }
        } else if (!session || session.state === "terminal") {
          if (session) {
            await admin
              .from("paynow_provider_sessions")
              .update({
                state: "terminal",
                last_status: "Cancelled",
                updated_at: new Date().toISOString(),
              })
              .eq("intent_id", intent.id);
          }
          const { error: failErr } = await admin.rpc("mark_paynow_settled", {
            p_external_ref: intent.external_ref,
            p_payload_hash: await sha256Hex(`paynow-customer-cancel:${intent.id}`),
            p_provider_ref: null,
            p_allocations: null,
            p_settlement_currency: null,
            p_settlement_amount: null,
            p_settlement_exchange_rate: null,
            p_success: false,
            p_failure_reason: "Cancelled uninitiated Paynow intent",
          });
          if (failErr) {
            return jsonResponse({ ok: false, error: failErr.message, order_id: orderId }, 409, cors);
          }
        } else {
          return jsonResponse(
            {
              ok: false,
              state: "uncertain",
              error: "Payment initiation is still being reconciled; try again in a moment.",
              order_id: orderId,
            },
            409,
            cors,
          );
        }
      }

      const second = await supabase.rpc("cancel_customer_commerce_order", {
        p_order_id: orderId,
      });
      if (!second.error && second.data && typeof second.data === "object" && (second.data as Record<string, unknown>).ok === true) {
        return jsonResponse({ ok: true, state: "cancelled", order_id: orderId }, 200, cors);
      }
      return jsonResponse(
        {
          ok: false,
          error: second.error?.message ?? "Order still has a pending payment confirmation.",
          order_id: orderId,
        },
        409,
        cors,
      );
    }
    const guestRequested=!!body && typeof body==="object" && ("guest_request_id" in body || "guest_token" in body);
    if (guestRequested && body?.checkout_mode !== undefined && body.checkout_mode !== "hosted") {
      return jsonResponse({error:"Guest payment supports hosted checkout only"},400,cors);
    }
    let guestIntent:string|null=null;
    let guestClient:ReturnType<typeof runtimeClient>|null=null;
    if(guestRequested){
      const origin=req.headers.get("Origin")??"";
      if(!["https://www.nissangtrauto.co.zw","https://nissangtrauto.co.zw"].includes(origin))return jsonResponse({error:"Guest payment origin unavailable"},403,cors);
      if(Deno.env.get("GUEST_PAYNOW_ENABLED")!=="1"||!paynowMerchant("USD"))return jsonResponse({error:"Online guest payment unavailable"},503,cors);
      if(typeof body.guest_request_id!=="string"||! /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(body.guest_request_id)||typeof body.guest_token!=="string"||! /^[a-f0-9]{64}$/.test(body.guest_token))return jsonResponse({error:"Guest order unavailable"},400,cors);
      guestClient=runtimeClient();
      const claim=await guestClient.rpc("claim_guest_paynow_checkout",{p_request_id:body.guest_request_id,p_token:body.guest_token});
      if(claim.error||!claim.data)return jsonResponse({error:"Guest payment reservation unavailable"},400,cors);
      if(claim.data.state==="settled")return jsonResponse({state:"settled"},200,cors);
      if(claim.data.state!=="claimed"||typeof claim.data.intent_id!=="string")return jsonResponse({error:"Guest payment requires review"},409,cors);
      guestIntent=claim.data.intent_id;
      // Only the capability-validated order may use the shared durable provider path.
      // Discard all client-supplied amounts, targets, payment metadata and redirects.
      for(const key of Object.keys(body))delete body[key];
      body.method="visa";body.return_url=origin+"/cart";body.additionalinfo="Nissan GTR guest collection order";
    }
    const {
      external_ref,
      pos_commerce_order_id,
      pos_split_leg_id,
      method,
      amount,
      currency = "USD",
      exchange_rate = 1,
      customer_id,
      commerce_order_id,
      sales_invoice_id,
      settlement_currency,
      settlement_amount,
      settlement_exchange_rate,
      metadata,
      return_url,
      cancel_url,
      result_url,
      additionalinfo,
      authemail,
      authphone,
      authname,
      phone,
      checkout_mode = "hosted",
    } = body ?? {};
    const customerOrderRef = commerce_order_id ?? sales_invoice_id ?? null;

    if (checkout_mode !== "hosted" && checkout_mode !== "mobile_express") {
      return jsonResponse({ error: "Unsupported Paynow checkout_mode" }, 400, cors);
    }
    const isMobileExpress = checkout_mode === "mobile_express";
    const expressPhone = typeof (phone ?? authphone) === "string"
      ? String(phone ?? authphone).trim()
      : "";
    const expressEmail = typeof authemail === "string" ? authemail.trim() : "";

    if (!method) {
      return jsonResponse({ error: "method required" }, 400, cors);
    }
    if (isMobileExpress) {
      if (method !== "ecocash" && method !== "onemoney") {
        return jsonResponse(
          { error: "Mobile Express Checkout supports ecocash or onemoney only" },
          400,
          cors,
        );
      }
      if (!/^0\d{9}$/.test(expressPhone)) {
        return jsonResponse(
          { error: "Local mobile number (07XXXXXXXX) required for Mobile Express Checkout" },
          400,
          cors,
        );
      }
      if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(expressEmail)) {
        return jsonResponse(
          { error: "Payer authemail required for Mobile Express Checkout" },
          400,
          cors,
        );
      }
    }
    if (!guestIntent && !customerOrderRef && !pos_commerce_order_id && !pos_split_leg_id && (!external_ref || !amount)) {
      return jsonResponse(
        {
          error:
            "external_ref, method, amount required (or commerce_order_id for customer self-pay)",
        },
        400,
        cors,
      );
    }

    if (!localStub) {
      if (typeof return_url !== "string" || !return_url.trim()) return jsonResponse({error:"Paynow return URL required"},400,cors);
      try {
    // The provider redirects only to the merchant storefront, never to a client-supplied origin.
    const returnTarget = new URL(String(return_url));
    if (returnTarget.protocol !== "https:" || returnTarget.username || returnTarget.password || returnTarget.port ||
        !["nissangtrauto.co.zw","www.nissangtrauto.co.zw"].includes(returnTarget.hostname) ||
        returnTarget.pathname !== (guestRequested?"/cart":"/checkout/return")) {
      return jsonResponse({error:"Invalid Paynow return URL"},400,cors);
    }
      } catch { return jsonResponse({error:"Invalid Paynow return URL"},400,cors); }
    }
    const pMetadata = mergeRedirectMetadata(metadata, {
      return_url,
      cancel_url,
      result_url,
    });

    // User-scoped client — never service_role on initiate.
    const supabase = createClient(
      Deno.env.get("SUPABASE_URL")!,
      Deno.env.get("SUPABASE_ANON_KEY")!,
      { global: { headers: { Authorization: authHeader } } },
    );

    if ([customerOrderRef, pos_commerce_order_id, pos_split_leg_id].filter(Boolean).length > 1) {
      return jsonResponse({error:"Specify one payment target"},400,cors);
    }
    const { data, error } = guestIntent ? {data:guestIntent,error:null} : pos_split_leg_id
      ? await supabase.rpc("create_pos_split_paynow_intent", {
        p_leg_id: pos_split_leg_id, p_method: method,
        p_external_ref: `PN-SPLIT-${pos_split_leg_id}`,
        p_settlement_currency: settlement_currency ?? null,
        p_settlement_amount: settlement_amount ?? null,
        p_settlement_exchange_rate: settlement_exchange_rate ?? null,
        p_metadata: pMetadata,
      })
      : pos_commerce_order_id
      ? await supabase.rpc("create_pos_paynow_intent", {
        p_order_id: pos_commerce_order_id, p_method: method,
        p_external_ref: external_ref ?? `PN-POS-${crypto.randomUUID()}`,
        p_settlement_currency: settlement_currency ?? null,
        p_settlement_amount: settlement_amount ?? null,
        p_settlement_exchange_rate: settlement_exchange_rate ?? null,
        p_metadata: pMetadata,
      })
      : customerOrderRef
      ? await supabase.rpc("create_customer_paynow_intent", {
          p_sales_invoice_id: customerOrderRef,
          p_method: method,
          p_external_ref: external_ref ?? null,
          p_amount: amount ?? null,
          p_settlement_currency: settlement_currency ?? null,
          p_settlement_amount: settlement_amount ?? null,
          p_settlement_exchange_rate: settlement_exchange_rate ?? null,
          p_metadata: pMetadata,
        })
      : await supabase.rpc("create_paynow_intent", {
          p_external_ref: external_ref,
          p_method: method,
          p_amount: amount,
          p_currency: currency,
          p_exchange_rate: exchange_rate,
          p_customer_id: customer_id ?? null,
          p_settlement_currency: settlement_currency ?? null,
          p_settlement_amount: settlement_amount ?? null,
          p_settlement_exchange_rate: settlement_exchange_rate ?? null,
          p_metadata: pMetadata,
        });

    if (error) {
      return jsonResponse({ error: error.message }, 400, cors);
    }

    const intentId = String(data);

    if (secretsMissing) {
      const checkoutUrl =
        typeof return_url === "string" && return_url.trim()
          ? stubCheckoutUrl(return_url.trim(), "paynow", intentId)
          : null;
      return jsonResponse(
        {
          intent_id: data,
          status: "pending",
          checkout_url: checkoutUrl,
          return_url: typeof return_url === "string" ? return_url : null,
          cancel_url: typeof cancel_url === "string" ? cancel_url : null,
          stub: true,
        },
        200,
        cors,
      );
    }

    // Load intent for reference + amount (customer path may auto-generate both).
    const { data: intent, error: intentErr } = await (guestClient??supabase)
      .from("paynow_payment_intents")
      .select("external_ref, amount, currency, settlement_currency, settlement_amount, status")
      .eq("id", intentId)
      .maybeSingle();

    if (intentErr || !intent) {
      return jsonResponse(
        {
          error: intentErr?.message ??
            "intent created but not readable for Paynow initiate",
        },
        500,
        cors,
      );
    }

    if (intent.status && !["pending","authorized"].includes(intent.status)) {
      return jsonResponse({error:"Payment intent is no longer pending"},409,cors);
    }
    const settlement = paynowSettlement(intent);
    if (guestRequested && settlement?.currency!=="USD") return jsonResponse({error:"Guest payment requires reconciliation"},409,cors);
    if (!settlement) return jsonResponse({ error: "Invalid persisted Paynow settlement" }, 409, cors);
    const merchant = paynowMerchant(settlement.currency);
    if (!merchant) return jsonResponse({ error: "Paynow unavailable for selected settlement currency" }, 503, cors);

    let expressTransport: MobileTransport | null = null;
    if (isMobileExpress) {
      if (!/^\d+$/.test(merchant.integrationId)) {
        return jsonResponse(
          { error: "Paynow merchant configuration invalid for Mobile Express Checkout" },
          503,
          cors,
        );
      }
      try {
        expressTransport = mobileExpressTransport(settlement.currency);
      } catch {
        return jsonResponse(
          { error: "Paynow Mobile Express relay configuration unavailable" },
          503,
          cors,
        );
      }
      if (!expressTransport) {
        return jsonResponse(
          { error: "Paynow Mobile Express Checkout unavailable for selected settlement currency" },
          503,
          cors,
        );
      }
    }

    const browserReturn =
      typeof return_url === "string" && return_url.trim()
        ? return_url.trim()
        : null;
    if (!browserReturn) {
      return jsonResponse(
        { error: "return_url required for Paynow checkout" },
        400,
        cors,
      );
    }

    const merchantTrace = isMobileExpress
      ? intentId.replace(/-/g, "").toLowerCase()
      : null;
    if (isMobileExpress && (!merchantTrace || !/^[a-f0-9]{32}$/.test(merchantTrace))) {
      return jsonResponse({ error: "Invalid payment intent trace for Mobile Express Checkout" }, 409, cors);
    }

    const admin = guestClient??createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    const {data: claim, error: claimError} = await admin.from("paynow_provider_sessions").upsert({
      intent_id: intentId,
      state:"initiating",
      checkout_mode: isMobileExpress ? "mobile_express" : "hosted",
      ...(merchantTrace ? { merchant_trace: merchantTrace } : {}),
      currency:settlement.currency,
      amount:settlement.amount,
    }, {onConflict:"intent_id",ignoreDuplicates:true}).select("intent_id").maybeSingle();
    if (claimError) return jsonResponse({error:"Payment session storage unavailable"},503,cors);
    if (!claim) {
      const {data: existing,error: existingError} = await admin.from("paynow_provider_sessions")
        .select("state,checkout_mode,checkout_url,mobile_instructions,currency,amount").eq("intent_id",intentId).maybeSingle();
      const existingMode = existing?.checkout_mode ?? "hosted";
      if (!existingError && existing?.state === "ready" && existingMode === (isMobileExpress ? "mobile_express" : "hosted") &&
          existing.currency === settlement.currency && formatMoney2(existing.amount) === formatMoney2(settlement.amount)) {
        if (!isMobileExpress && existing.checkout_url) {
          return jsonResponse({intent_id:intentId,status:"pending",checkout_mode:"hosted",checkout_url:existing.checkout_url,stub:false,reused:true},200,cors);
        }
        if (isMobileExpress && existing.mobile_instructions) {
          return jsonResponse({intent_id:intentId,status:"pending",checkout_mode:"mobile_express",checkout_url:null,instructions:existing.mobile_instructions,stub:false,reused:true},200,cors);
        }
      }
      return jsonResponse({error:"Existing payment session requires reconciliation; do not start another payment",intent_id:intentId},409,cors);
    }
    // Never trust client result_url for PSP webhook registration.
    const resultUrl = defaultWebhookUrl("paynow-webhook");

    try {
      if (isMobileExpress) {
        const expressBody = await encodeMobileExpressRequest(
          {
            integrationId: merchant.integrationId,
            reference: intent.external_ref,
            amount: formatMoney2(settlement.amount),
            additionalinfo:
              typeof additionalinfo === "string" && additionalinfo.trim()
                ? additionalinfo.trim()
                : `Invoice payment ${intent.external_ref}`,
            returnurl: browserReturn,
            resulturl: resultUrl,
            authemail: expressEmail,
            method: method as MobileMethod,
            phone: expressPhone,
            merchanttrace: merchantTrace!,
          },
          merchant.integrationKey,
        );
        const expressResult = await sendMobileExpress(
          expressTransport!,
          expressBody,
          merchant.integrationKey,
        );
        if (expressResult.kind === "rejected") {
          throw new PaynowInitiationRejected("Paynow rejected mobile Express initiation");
        }
        if (expressResult.kind !== "accepted") {
          throw new Error("Paynow mobile Express initiation uncertain");
        }
        const trimmedInstructions = expressResult.instructions.trim();
        const {data: saved, error: stored} = await admin.from("paynow_provider_sessions").update({
          state: "ready",
          checkout_url: null,
          poll_url: expressResult.pollurl,
          mobile_instructions: trimmedInstructions,
          updated_at: new Date().toISOString(),
        }).eq("intent_id", intentId).eq("state", "initiating").select("intent_id").maybeSingle();
        if (stored || !saved) throw new Error("Could not persist mobile Express provider session");
        return jsonResponse(
          {
            intent_id: data,
            status: "pending",
            checkout_mode: "mobile_express",
            checkout_url: null,
            instructions: trimmedInstructions,
            // poll_url stays server-side only (webhook poll confirm).
            return_url: browserReturn,
            cancel_url: typeof cancel_url === "string" ? cancel_url : null,
            result_url: resultUrl,
            stub: false,
          },
          200,
          cors,
        );
      }

      const initiated = await initiatePaynowTransaction({
        ...merchant,
        reference: intent.external_ref,
        amount: formatMoney2(settlement.amount),
        additionalinfo:
          typeof additionalinfo === "string" && additionalinfo.trim()
            ? additionalinfo.trim()
            : `Invoice payment ${intent.external_ref}`,
        returnurl: browserReturn,
        resulturl: resultUrl,
        authemail:
          typeof authemail === "string" && authemail.trim()
            ? authemail.trim()
            : undefined,
        authphone:
          typeof authphone === "string" && authphone.trim()
            ? authphone.trim()
            : undefined,
        authname:
          typeof authname === "string" && authname.trim()
            ? authname.trim()
            : undefined,
      });

      const checkout = new URL(initiated.browserurl);
      const poll = new URL(initiated.pollurl);
      const allowedHost = (u: URL) => u.protocol === "https:" && !u.port && !u.username && !u.password &&
        ["www.paynow.co.zw","paynow.co.zw","staging.paynow.co.zw"].includes(u.hostname);
      if (!allowedHost(checkout) || !allowedHost(poll) || !/^\/interface\/checkpayment\/?$/i.test(poll.pathname)) {
        throw new Error("Invalid provider URL");
      }
      const {data: saved,error: stored} = await admin.from("paynow_provider_sessions").update({
        state:"ready", checkout_url:checkout.href, poll_url:poll.href, updated_at:new Date().toISOString(),
      }).eq("intent_id",intentId).eq("state","initiating").select("intent_id").maybeSingle();
      if (stored || !saved) throw new Error("Could not persist provider session");
      return jsonResponse(
        {
          intent_id: data,
          status: "pending",
          checkout_url: initiated.browserurl,
          // poll_url stays server-side only (webhook poll confirm).
          return_url: browserReturn,
          cancel_url: typeof cancel_url === "string" ? cancel_url : null,
          result_url: resultUrl,
          stub: false,
        },
        200,
        cors,
      );
    } catch (providerErr) {
      if (providerErr instanceof PaynowInitiationRejected) {
        const failureReason = providerErr.providerReason
          ? `Paynow rejected initiation: ${providerErr.providerReason}`
          : "Paynow rejected initiation";
        const {error: rejected}=await admin.rpc("mark_paynow_settled",{
          p_external_ref:intent.external_ref,p_payload_hash:await sha256Hex(`paynow-initiation-rejected:${intentId}`),
          p_provider_ref:null,p_allocations:null,p_settlement_currency:null,p_settlement_amount:null,
          p_settlement_exchange_rate:null,p_success:false,p_failure_reason:failureReason,
        });
        if (!rejected) {
          await admin.from("paynow_provider_sessions").update({state:"terminal",last_status:"Rejected",updated_at:new Date().toISOString()}).eq("intent_id",intentId).eq("state","initiating");
          return jsonResponse({error:"Paynow rejected the payment request; no payment was confirmed",provider_reason:providerErr.providerReason,intent_id:intentId},422,cors);
        }
      }
      // An ambiguous initiation must never create a second external transaction on retry.
      await admin.from("paynow_provider_sessions").update({state:"uncertain",updated_at:new Date().toISOString()})
        .eq("intent_id",intentId).eq("state","initiating");
      return jsonResponse(
        { error: "Paynow initiation could not be confirmed; reconcile before retrying", intent_id: data },
        502,
        cors,
      );
    }
  } catch (e) {
    return jsonResponse({ error: String(e) }, 500, corsHeaders(req));
  }
}
