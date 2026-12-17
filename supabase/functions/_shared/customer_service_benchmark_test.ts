import { assert, assertEquals } from "jsr:@std/assert@1";
import { selectCustomerServiceSkill, type SupportChannel } from "./customer_service_skills.ts";
import { evaluateChannelPolicy } from "./customer_service_policy.ts";
import { selectFreeModels } from "./openrouter_routing.ts";
import {
  buildQuarantineRecord,
  sniffMediaKind,
  validatePrivateMediaFetchUrl,
} from "./waha_media_quarantine.ts";
import { encodeMobileExpressRequest } from "./paynow_express_protocol.ts";
import { buildComparisonSummary, buildDiscoveryCard } from "../storefront-assistant/enrichment.ts";

Deno.test("QA-03 benchmark: channel skill routing, policy enforcement, and zero-cost model selection meet SLOs", () => {
  const cases: Array<{ channel: SupportChannel; query: string; media: boolean; confirmed: boolean; consent: boolean }> = [
    { channel: "public_suggest", query: "oil filter R35", media: false, confirmed: false, consent: false },
    { channel: "website_assistant", query: "Return status 00000000-0000-4000-8000-000000000101", media: false, confirmed: true, consent: true },
    { channel: "website_assistant", query: "brake pads GTR", media: true, confirmed: true, consent: true },
    { channel: "whatsapp", query: "ndinoda ma brake pads", media: false, confirmed: false, consent: false },
    { channel: "whatsapp", query: "refund status 0771234567", media: true, confirmed: false, consent: false },
  ];

  const t0 = performance.now();
  let routedCount = 0;
  for (let iter = 0; iter < 100; iter++) {
    for (const item of cases) {
      const plan = selectCustomerServiceSkill(item.channel, item.query, item.media);
      const policy = evaluateChannelPolicy(item.channel, plan, {
        confirmedAccount: item.confirmed,
        consent: item.consent,
        hasMedia: item.media,
        inputLength: item.query.length,
      });
      assertEquals(policy.zeroCostOpenRouterOnly, true);
      if (item.channel !== "website_assistant") {
        assertEquals(policy.usesExternalModel, false);
      }
      routedCount++;
    }
  }
  const routingElapsedMs = performance.now() - t0;
  assertEquals(routedCount, 500);
  assert(routingElapsedMs < 2000, `Expected 500 skill+policy routes under 2000ms, got ${routingElapsedMs}ms`);

  const catalogue = [
    {
      id: "paid/frontier-model",
      context_length: 128000,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "response_format", "reasoning"],
      pricing: { prompt: "0.002", completion: "0.004", image: "0", request: "0" },
    },
    {
      id: "nvidia/nemotron-3.5-lightning:free",
      context_length: 65536,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "response_format", "reasoning"],
      pricing: { prompt: "0", completion: "0", image: "0", request: "0" },
    },
    {
      id: "google/gemma-4-31b-it:free",
      context_length: 32768,
      architecture: { input_modalities: ["text"], output_modalities: ["text"] },
      supported_parameters: ["max_tokens", "response_format", "reasoning"],
      pricing: { prompt: "0", completion: "0", image: "0", request: "0" },
    },
  ];
  const selected = selectFreeModels(catalogue, { task: "finance", json: true, maxOutputTokens: 512 }, 1200);
  assertEquals(selected, ["nvidia/nemotron-3.5-lightning:free", "google/gemma-4-31b-it:free"]);
});

Deno.test("QA-03 benchmark: WAHA media quarantine sniffing, SSRF rejection, and hashing throughput meet SLOs", async () => {
  const jpeg = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10, 0x4a, 0x46]);
  const svg = new TextEncoder().encode("<svg xmlns='http://www.w3.org/2000/svg'><script>alert(1)</script></svg>");
  const allow = ["waha.gtr.example.invalid"];

  const t0 = performance.now();
  for (let i = 0; i < 100; i++) {
    assertEquals(sniffMediaKind(jpeg, "image/jpeg")?.mime, "image/jpeg");
    assertEquals(sniffMediaKind(svg, "image/svg+xml"), null);
    assertEquals(validatePrivateMediaFetchUrl("https://169.254.169.254/latest", allow).ok, false);
    const rec = await buildQuarantineRecord(jpeg, {
      sourceUrl: "https://waha.gtr.example.invalid/files/attachment.jpg",
      allowedHosts: allow,
      declaredMime: "image/jpeg",
      nowMs: 1765972800000,
      enabled: true,
    });
    assert(rec.ok && rec.aiEligible === false);
  }
  const elapsedMs = performance.now() - t0;
  assert(elapsedMs < 2000, `Expected 100 quarantine cycles under 2000ms, got ${elapsedMs}ms`);
});

Deno.test("QA-03 benchmark: Paynow Express encoding and storefront enrichment throughput meet SLOs", async () => {
  const t0 = performance.now();
  for (let i = 0; i < 250; i++) {
    const encoded = await encodeMobileExpressRequest(
      {
        integrationId: "12345",
        reference: `INV-2026-${i}`,
        amount: "25.00",
        returnurl: "https://app.gtr.example.invalid/return",
        resulturl: "https://api.gtr.example.invalid/webhook",
        authemail: "customer@example.invalid",
        method: "ecocash",
        phone: "0771234567",
      },
      "00000000-0000-4000-8000-000000000099",
    );
    assert(encoded.includes("hash="));

    const c1 = buildDiscoveryCard({
      stock_item_id: "00000000-0000-4000-8000-000000000101",
      title: "Nissan oil filter",
      category: "Filters",
      qty_saleable: 2,
      reorder_point: 3,
      unit_price: 25,
      currency: "USD",
      discount_kind: "fixed",
      discount_value: 5,
    });
    const c2 = buildDiscoveryCard({
      stock_item_id: "00000000-0000-4000-8000-000000000102",
      title: "OEM oil filter",
      category: "Filters",
      qty_saleable: 10,
      reorder_point: 2,
      unit_price: 22,
      currency: "USD",
    });
    const cmp = buildComparisonSummary([c1, c2]);
    assertEquals(cmp?.lowestPriceId, "00000000-0000-4000-8000-000000000101");
    assertEquals(cmp?.lowestEffectivePrice, 20);
  }
  const elapsedMs = performance.now() - t0;
  assert(elapsedMs < 2000, `Expected 250 encode+enrichment iterations under 2000ms, got ${elapsedMs}ms`);
});
