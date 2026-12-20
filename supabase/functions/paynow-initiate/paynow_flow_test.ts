import { assert, assertEquals } from "jsr:@std/assert@1";
import { handle as paynowStart } from "./handler.ts";

const FIXTURE = "00000000-0000-4000-8000-000000000123";
const REF = "PN-POS-FLOW-123";
const KEY = "fixture-paynow-key-not-live";
const ANON = "fixture-anon-key";
const ROLE = "fixture-service-role";
const BEARER = "Bearer fixture-staff-token";
const POLL = "https://www.paynow.co.zw/Interface/CheckPayment/?guid=fixture";
const CHECKOUT_URL = "https://www.paynow.co.zw/Payment/ConfirmPayment/123456";

const BASE_ENV: Record<string, string> = {
  SUPABASE_URL: "http://127.0.0.1:54321",
  SUPABASE_PUBLIC_URL: "https://api.nissangtrauto.co.zw",
  SUPABASE_ANON_KEY: ANON,
  SUPABASE_SERVICE_ROLE_KEY: ROLE,
  ENVIRONMENT: "test",
  PAYNOW_USD_INTEGRATION_ID: "26251",
  PAYNOW_USD_INTEGRATION_KEY: KEY,
  PAYNOW_ALLOW_UNVERIFIED_LOCAL: "0",
};

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json" },
  });

async function paynowForm(entries: Record<string, string>, key = KEY) {
  const vals = Object.values(entries).join("") + key;
  const buf = await crypto.subtle.digest("SHA-512", new TextEncoder().encode(vals));
  const hash = Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, "0"))
    .join("")
    .toUpperCase();
  const p = new URLSearchParams(entries);
  p.set("hash", hash);
  return p.toString();
}

async function withFlowFixture(
  extraEnv: Record<string, string>,
  fn: (state: {
    paynowFields: Record<string, string> | null;
    smsPayload: Record<string, unknown> | null;
  }) => Promise<void>,
) {
  const clearKeys = [
    "PAYNOW_RELAY_BASE_URL",
    "PAYNOW_RELAY_SECRET",
    "SMS_GATEWAY_API_KEY",
    "SMS_GATEWAY_BASE_URL",
    "SMS_GATEWAY_SENDER",
    "EMAIL_API_KEY",
    "EMAIL_FROM",
    "BREVO_API_KEY",
    "BREVO_FROM_EMAIL",
    "WAHA_ORIGIN",
    "WAHA_API_KEY",
    "WAHA_SESSION",
    "WAHA_ACCOUNT_ID",
    "WHATSAPP_ACCESS_TOKEN",
    "WHATSAPP_PHONE_NUMBER_ID",
  ];
  const restore = new Map<string, string | undefined>();
  for (const k of [...Object.keys(BASE_ENV), ...clearKeys, ...Object.keys(extraEnv)]) {
    restore.set(k, Deno.env.get(k));
  }
  for (const k of clearKeys) Deno.env.delete(k);
  for (const [k, v] of Object.entries(BASE_ENV)) Deno.env.set(k, v);
  for (const [k, v] of Object.entries(extraEnv)) Deno.env.set(k, v);

  const realFetch = globalThis.fetch;
  const state = {
    paynowFields: null as Record<string, string> | null,
    smsPayload: null as Record<string, unknown> | null,
  };

  globalThis.fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const req = new Request(input, init);
    const url = new URL(req.url);

    if (url.origin === BASE_ENV.SUPABASE_URL) {
      if (url.pathname === "/rest/v1/rpc/create_pos_paynow_intent") {
        return json(FIXTURE);
      }
      if (url.pathname === "/rest/v1/rpc/claim_paynow_provider_session") {
        return json({ claimed: true });
      }
      if (url.pathname === "/rest/v1/paynow_payment_intents") {
        return json({
          external_ref: REF,
          amount: 2,
          currency: "USD",
          settlement_currency: "USD",
          settlement_amount: 2,
          status: "pending",
        });
      }
      if (url.pathname === "/rest/v1/paynow_provider_sessions") {
        if (req.method === "PATCH") return json({ intent_id: FIXTURE });
        return json({ intent_id: FIXTURE, state: "initiating" });
      }
      return json({});
    }

    if (url.origin === "https://www.paynow.co.zw") {
      const form = new URLSearchParams(await req.text());
      state.paynowFields = Object.fromEntries(form.entries());
      return new Response(
        await paynowForm({
          status: "Ok",
          browserurl: CHECKOUT_URL,
          pollurl: POLL,
        }),
        { status: 200, headers: { "Content-Type": "application/x-www-form-urlencoded" } },
      );
    }

    if (url.origin === "https://sms-fixture.invalid") {
      state.smsPayload = await req.json() as Record<string, unknown>;
      return json({ id: "sms-123" }, 200);
    }

    throw new Error(`Unexpected fetch to ${req.url}`);
  };

  try {
    await fn(state);
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of restore.entries()) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
}

function posRequest(body: Record<string, unknown>) {
  return new Request("http://local/paynow-initiate", {
    method: "POST",
    headers: { Authorization: BEARER, "Content-Type": "application/json" },
    body: JSON.stringify({
      pos_commerce_order_id: FIXTURE,
      return_url: "https://www.nissangtrauto.co.zw/checkout/return?order=" + FIXTURE + "&source=pos",
      ...body,
    }),
  });
}

Deno.test("paynow-initiate rejects invalid paynow_flow and link inputs", async () => {
  await withFlowFixture({}, async () => {
    const badFlow = await paynowStart(posRequest({ paynow_flow: "weird" }));
    assertEquals(badFlow.status, 400);

    const badChannel = await paynowStart(posRequest({
      paynow_flow: "payment_link",
      link_channel: "carrier_pigeon",
      link_recipient: "0771234567",
    }));
    assertEquals(badChannel.status, 400);

    const badEmail = await paynowStart(posRequest({
      paynow_flow: "payment_link",
      link_channel: "email",
      link_recipient: "not-an-email",
    }));
    assertEquals(badEmail.status, 400);

    const badPhone = await paynowStart(posRequest({
      paynow_flow: "payment_link",
      link_channel: "sms",
      link_recipient: "12345",
    }));
    assertEquals(badPhone.status, 400);
  });
});

Deno.test("paynow-initiate local_checkout strips auth fields so payer enters details as guest", async () => {
  await withFlowFixture({}, async (state) => {
    const res = await paynowStart(posRequest({
      paynow_flow: "local_checkout",
      authemail: "staff@example.com",
      authphone: "0771234567",
      authname: "Walk In",
    }));
    assertEquals(res.status, 200);
    const body = await res.json();
    assertEquals(body.checkout_url, CHECKOUT_URL);
    assertEquals(body.paynow_flow, "local_checkout");
    assert(state.paynowFields, "Paynow initiate should be called");
    assertEquals(state.paynowFields.authemail, undefined);
    assertEquals(state.paynowFields.authphone, undefined);
    assertEquals(state.paynowFields.authname, undefined);
  });
});

Deno.test("paynow-initiate payment_link sends branded SMS link when gateway is configured", async () => {
  await withFlowFixture(
    {
      SMS_GATEWAY_API_KEY: "fixture-sms-key",
      SMS_GATEWAY_BASE_URL: "https://sms-fixture.invalid/v1",
      SMS_GATEWAY_SENDER: "GTRAuto",
    },
    async (state) => {
      const res = await paynowStart(posRequest({
        paynow_flow: "payment_link",
        link_channel: "sms",
        link_recipient: "0771234567",
        authemail: "ignored@example.com",
      }));
      assertEquals(res.status, 200);
      const body = await res.json();
      assertEquals(body.checkout_url, CHECKOUT_URL);
      assertEquals(body.paynow_flow, "payment_link");
      assertEquals(body.link_delivery?.status, "sent");
      assertEquals(body.link_delivery?.recipient, "+263771234567");
      assertEquals(state.paynowFields?.authemail, undefined);
      assert(state.smsPayload, "SMS gateway should receive POST");
      assertEquals(state.smsPayload.to, "+263771234567");
      assert(String(state.smsPayload.text).includes(CHECKOUT_URL));
      assert(String(state.smsPayload.text).includes("Nissan GTR Auto"));
    },
  );
});

Deno.test("paynow-initiate payment_link preserves checkout_url when WhatsApp/Email provider is unconfigured", async () => {
  await withFlowFixture({}, async () => {
    const waRes = await paynowStart(posRequest({
      paynow_flow: "payment_link",
      link_channel: "whatsapp",
      link_recipient: "0771234567",
    }));
    assertEquals(waRes.status, 200);
    const waBody = await waRes.json();
    assertEquals(waBody.checkout_url, CHECKOUT_URL);
    assertEquals(waBody.link_delivery?.status, "provider_unconfigured");

    const emRes = await paynowStart(posRequest({
      paynow_flow: "payment_link",
      link_channel: "email",
      link_recipient: "buyer@example.com",
    }));
    assertEquals(emRes.status, 200);
    const emBody = await emRes.json();
    assertEquals(emBody.checkout_url, CHECKOUT_URL);
    assertEquals(emBody.link_delivery?.status, "provider_unconfigured");
  });
});
