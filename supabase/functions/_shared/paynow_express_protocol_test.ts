import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import {
  encodeMobileExpressRequest,
  type MobileExpressRequest,
  parseMobileExpressResponse,
  PAYNOW_EXPRESS_PATH,
} from "./paynow_express_protocol.ts";
import {
  paynowHashFromValues,
  verifyPaynowMessageHash,
} from "./payment_edge.ts";
import {
  mobileExpressTransport,
  sendMobileExpress,
} from "./paynow_express_transport.ts";

// Deliberately fictional merchant, URLs and key. No network or merchant account.
const key = "fixture-only-not-a-merchant-key";
const base: MobileExpressRequest = {
  integrationId: "123",
  reference: "EXPR-FIXTURE",
  amount: "19.00",
  returnurl: "https://merchant.example.invalid/return",
  resulturl: "https://merchant.example.invalid/webhook",
  authemail: "qa@example.invalid",
  method: "ecocash",
  phone: "0771111111",
};
const pollurl =
  "https://www.paynow.co.zw/interface/checkpayment/?guid=fixture-only";
async function signed(fields: [string, string][], signKey = key) {
  return new URLSearchParams([...fields, [
    "Hash",
    await paynowHashFromValues(fields.map(([, v]) => v), signKey),
  ]]).toString();
}
Deno.test("official mobile Express request includes distinct endpoint, method, phone and signed exact amount", async () => {
  assertEquals(PAYNOW_EXPRESS_PATH, "/interface/remotetransaction");
  for (
    const phone of ["0771111111", "0772222222", "0773333333", "0774444444"]
  ) {
    const body = await encodeMobileExpressRequest({ ...base, phone }, key);
    const fields = new URLSearchParams(body);
    assertEquals(fields.get("phone"), phone);
    assertEquals(fields.get("method"), "ecocash");
    assertEquals(fields.get("status"), "Message");
    assertEquals(fields.get("amount"), "19.00");
    assertEquals((await verifyPaynowMessageHash(body, key)).ok, true);
  }
});
Deno.test("ZiG merchant fixture uses its own signed settlement amount and method", async () => {
  const zigKey = "different-synthetic-key";
  const body = await encodeMobileExpressRequest({
    ...base,
    integrationId: "456",
    amount: "503.18",
    method: "onemoney",
  }, zigKey);
  assertEquals(new URLSearchParams(body).get("amount"), "503.18");
  assertEquals((await verifyPaynowMessageHash(body, key)).ok, false);
  assertEquals((await verifyPaynowMessageHash(body, zigKey)).ok, true);
});
Deno.test("mobile response accepts signed polling capability and instructions without browser redirect", async () => {
  const body = await signed([["Status", "Ok"], ["PollUrl", pollurl], [
    "Instructions",
    "Fixture: authorize on handset",
  ]]);
  assertEquals(await parseMobileExpressResponse(200, body, key), {
    kind: "accepted",
    pollurl,
    instructions: "Fixture: authorize on handset",
  });
});
Deno.test("explicit insufficient funds is rejected; transport challenge and timeouts are uncertain", async () => {
  assertEquals(
    await parseMobileExpressResponse(
      200,
      "Status=Error&Error=Insufficient+balance",
      key,
    ),
    { kind: "rejected" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      403,
      "Status=Error&Error=Insufficient+balance",
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(await parseMobileExpressResponse(503, "", key), {
    kind: "uncertain",
  });
});
Deno.test("unsigned success, wrong merchant signature, duplicate fields and foreign URLs fail closed", async () => {
  const fields: [string, string][] = [["Status", "Ok"], ["PollUrl", pollurl], [
    "Instructions",
    "fixture",
  ]];
  assertEquals(
    await parseMobileExpressResponse(
      200,
      new URLSearchParams(fields).toString(),
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      200,
      await signed(fields, "wrong-key"),
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      200,
      await signed([...fields, ["status", "Ok"]]),
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      200,
      await signed([["Status", "Ok"], [
        "PollUrl",
        "https://example.invalid/interface/checkpayment/?guid=fixture",
      ], ["Instructions", "fixture"]]),
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      200,
      await signed([["Status", "Ok"], ["PollUrl", pollurl]]),
      key,
    ),
    { kind: "uncertain" },
  );
  assertEquals(
    await parseMobileExpressResponse(
      200,
      await signed([["Status", "Error"], ["Error", "fixture"]], "wrong-key"),
      key,
    ),
    { kind: "uncertain" },
  );
});
Deno.test("invalid amount, email, mobile, unsupported method, bad trace and insecure result URL reject before transport", async () => {
  for (
    const override of [
      { amount: "0.00" },
      { amount: "1.234" },
      { authemail: "" },
      { phone: "+263771111111" },
      { method: "visa" as MobileExpressRequest["method"] },
      { resulturl: "http://merchant.example.invalid/webhook" },
      { merchanttrace: "NOT-32-LOWER-HEX" },
    ]
  ) {
    await assertRejects(() =>
      encodeMobileExpressRequest({ ...base, ...override }, key)
    );
  }
  const traced = await encodeMobileExpressRequest(
    { ...base, merchanttrace: "00000000000040008000000000000123" },
    key,
  );
  assertEquals(
    new URLSearchParams(traced).get("merchanttrace"),
    "00000000000040008000000000000123",
  );
  assertEquals((await verifyPaynowMessageHash(traced, key)).ok, true);

  const oversized = await signed([
    ["Status", "Ok"],
    ["PollUrl", pollurl],
    ["Instructions", "x".repeat(1001)],
  ]);
  assertEquals(await parseMobileExpressResponse(200, oversized, key), {
    kind: "uncertain",
  });
});

Deno.test("mobileExpressTransport fails closed unless currency flag and relay flag are explicitly enabled", async () => {
  const keys = [
    "PAYNOW_MOBILE_EXPRESS_USD_ENABLED",
    "PAYNOW_MOBILE_EXPRESS_ZIG_ENABLED",
    "PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED",
    "PAYNOW_RELAY_BASE_URL",
    "PAYNOW_RELAY_SECRET",
  ];
  const saved = new Map(keys.map((k) => [k, Deno.env.get(k)]));
  const realFetch = globalThis.fetch;
  try {
    for (const k of keys) Deno.env.delete(k);
    assertEquals(mobileExpressTransport("USD"), null);

    Deno.env.set("PAYNOW_MOBILE_EXPRESS_USD_ENABLED", "1");
    assertEquals(mobileExpressTransport("USD"), {
      url: "https://www.paynow.co.zw/interface/remotetransaction",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
    });
    assertEquals(mobileExpressTransport("ZIG"), null);

    Deno.env.set("PAYNOW_RELAY_BASE_URL", "http://10.78.0.2:8443");
    Deno.env.set("PAYNOW_RELAY_SECRET", "fixture-relay-secret");
    assertEquals(mobileExpressTransport("USD"), null);

    Deno.env.set("PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED", "1");
    const transport = mobileExpressTransport("USD")!;
    assertEquals(transport, {
      url: "http://10.78.0.2:8443/interface/remotetransaction",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "X-Paynow-Relay-Secret": "fixture-relay-secret",
      },
    });

    globalThis.fetch = () => Promise.reject(new Error("network down"));
    assertEquals(await sendMobileExpress(transport, "id=1", key), {
      kind: "uncertain",
    });
  } finally {
    globalThis.fetch = realFetch;
    for (const [k, v] of saved) {
      if (v === undefined) Deno.env.delete(k);
      else Deno.env.set(k, v);
    }
  }
});
