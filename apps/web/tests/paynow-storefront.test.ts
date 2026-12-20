import assert from "node:assert/strict";
import { test } from "node:test";
import type { SupabaseClient } from "@gtr/supabase-client";
import { createCustomerPaynowIntent } from "../lib/customer-storefront.ts";

type FakeOpts = {
  customer?: { email?: string | null; phone_e164?: string | null; whatsapp_e164?: string | null; display_name?: string | null } | null;
  sessionUser?: { email?: string | null; user_metadata?: Record<string, unknown> } | null;
};

function makeFakeClient(opts: FakeOpts) {
  const invoked: Array<{ fn: string; body: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      assert.equal(table, "customers");
      const chain = {
        eq() {
          return chain;
        },
        limit() {
          return {
            async maybeSingle() {
              return { data: opts.customer ?? null, error: null };
            },
          };
        },
      };
      return {
        select() {
          return chain;
        },
      };
    },
    auth: {
      async getSession() {
        return {
          data: {
            session: opts.sessionUser ? { user: opts.sessionUser } : null,
          },
          error: null,
        };
      },
    },
    functions: {
      async invoke(fn: string, init: { body: Record<string, unknown> }) {
        invoked.push({ fn, body: init.body });
        return {
          data: {
            intent_id: "intent-1",
            checkout_url: "https://www.paynow.co.zw/Payment/ConfirmPayment/1",
          },
          error: null,
        };
      },
    },
  };
  return { client: client as unknown as SupabaseClient, invoked };
}

test("createCustomerPaynowIntent omits authemail on hosted checkout while forwarding phone/name and ZiG settlement", async () => {
  const { client, invoked } = makeFakeClient({
    customer: {
      email: null,
      phone_e164: "+263771112233",
      whatsapp_e164: "+263779999999",
      display_name: "Takudzwa Moyo",
    },
    sessionUser: {
      email: "takudzwa@example.co.zw",
      user_metadata: { full_name: "Fallback Name" },
    },
  });

  const res = await createCustomerPaynowIntent(client, "ord-123", "ecocash", {
    currency: "ZIG",
    amount: 1059.33,
    exchangeRate: 26.4833,
  });

  assert.equal(res.ok, true);
  assert.equal(invoked.length, 1);
  assert.equal(invoked[0].fn, "paynow-initiate");
  const body = invoked[0].body;
  assert.equal("authemail" in body, false);
  assert.equal(body.authphone, "+263771112233");
  assert.equal(body.authname, "Takudzwa Moyo");
  assert.equal(body.settlement_currency, "ZIG");
  assert.equal(body.settlement_amount, 1059.33);
  assert.equal(body.settlement_exchange_rate, 26.4833);
});

test("createCustomerPaynowIntent prefers explicit phone/name overrides and still omits authemail", async () => {
  const { client, invoked } = makeFakeClient({
    customer: {
      email: "profile@example.co.zw",
      phone_e164: "+263771112233",
      display_name: "Profile Name",
    },
    sessionUser: { email: "session@example.co.zw" },
  });

  const res = await createCustomerPaynowIntent(client, "ord-456", "visa", undefined, undefined, {
    email: " override@example.co.zw ",
    phone: " +263770001122 ",
    name: " Explicit Name ",
  });

  assert.equal(res.ok, true);
  const body = invoked[0].body;
  assert.equal("authemail" in body, false);
  assert.equal(body.authphone, "+263770001122");
  assert.equal(body.authname, "Explicit Name");
});

test("createCustomerPaynowIntent surfaces sanitized provider_reason on rejected initiation", async () => {
  const client = {
    from() {
      return {
        select() {
          return {
            limit() {
              return { async maybeSingle() { return { data: null, error: null }; } };
            },
          };
        },
      };
    },
    auth: {
      async getSession() { return { data: { session: null }, error: null }; },
    },
    functions: {
      async invoke() {
        return {
          data: null,
          error: {
            context: new Response(
              JSON.stringify({
                error: "Paynow rejected the payment request; no payment was confirmed",
                provider_reason: "Invalid merchant reference for owner@example.com",
              }),
              { status: 422, headers: { "Content-Type": "application/json" } },
            ),
          },
        };
      },
    },
  } as unknown as SupabaseClient;

  const res = await createCustomerPaynowIntent(client, "ord-err", "ecocash");
  assert.equal(res.ok, false);
  if (!res.ok) {
    assert.match(res.error, /Invalid merchant reference for <redacted-email>/);
  }
});

test("createCustomerPaynowIntent omits blank or missing payer fields cleanly", async () => {
  const { client, invoked } = makeFakeClient({
    customer: {
      email: "   ",
      phone_e164: "",
      whatsapp_e164: "  ",
      display_name: null,
    },
    sessionUser: { email: "  ", user_metadata: { name: "   " } },
  });

  const res = await createCustomerPaynowIntent(client, "ord-789", "ecocash", undefined, undefined, {
    email: "   ",
    phone: null,
    name: "",
  });

  assert.equal(res.ok, true);
  const body = invoked[0].body;
  assert.equal("authemail" in body, false);
  assert.equal("authphone" in body, false);
  assert.equal("authname" in body, false);
});
