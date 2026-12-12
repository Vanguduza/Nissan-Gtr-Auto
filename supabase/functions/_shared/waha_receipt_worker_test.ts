import {
  readBoundedReceipt,
  readWahaReceiptConfig,
  type ReceiptRpc,
  runWahaReceiptWorker,
  type WahaReceiptConfig,
} from "./waha_receipt_worker.ts";
import type { ReceiptClaim } from "./waha_receipt_attempt.ts";
import type { HttpClient } from "./waha_transport.ts";
const cfg: WahaReceiptConfig = {
  origin: "https://fixture.invalid",
  apiKey: "synthetic",
  session: "fixture",
  accountId: "111@c.us",
  generation: 1,
};
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw Error("Unexpected fixture result");
  }
}
async function fixture() {
  const bytes = new TextEncoder().encode("%PDF-1.4 synthetic");
  const sha = Array.from(
    new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    (b) => b.toString(16).padStart(2, "0"),
  ).join("");
  const claim: ReceiptClaim = {
    id: "00000000-0000-4000-8000-000000000001",
    attempt: 1,
    provider: "waha_gows",
    session: cfg.session,
    accountId: cfg.accountId,
    generation: 1,
    recipient: "+263700000000",
    artifactSha256: sha,
    storagePath: "00000000-0000-4000-8000-000000000002/" + sha + ".pdf",
    byteSize: bytes.length,
    caption: "Synthetic",
  };
  return { claim, bytes };
}
Deno.test("WAHA receipt configuration is disabled unless explicitly enabled", () => {
  equal(readWahaReceiptConfig(() => undefined), null);
  let rejected = false;
  try {
    readWahaReceiptConfig((k) =>
      k === "WAHA_RECEIPTS_ENABLED" ? "true" : undefined
    );
  } catch {
    rejected = true;
  }
  equal(rejected, true);
});
Deno.test("private receipt fetch is fixed origin, bounded and redirect rejecting", async () => {
  const f = await fixture();
  const http: HttpClient = async (url, init) => {
    equal(
      url,
      "http://storage.fixture.invalid/storage/v1/object/authenticated/customer-receipts/" +
        f.claim.storagePath,
    );
    equal(init.redirect, "error");
    return new Response(f.bytes);
  };
  equal(
    Array.from(
      await readBoundedReceipt(
        f.claim,
        2097152,
        "http://storage.fixture.invalid",
        "synthetic",
        http,
      ),
    ),
    Array.from(f.bytes),
  );
  for (
    const payload of [
      new Uint8Array(f.bytes.length + 1),
      new Uint8Array(f.bytes.length - 1),
    ]
  ) {
    let rejected = false;
    try {
      await readBoundedReceipt(
        f.claim,
        2097152,
        "http://storage.fixture.invalid",
        "synthetic",
        async () => new Response(payload),
      );
    } catch {
      rejected = true;
    }
    equal(rejected, true);
  }
});
Deno.test("worker binds exact database attempt and completes verified synthetic document", async () => {
  const f = await fixture();
  const calls: string[] = [];
  let completion: unknown;
  const rpc: ReceiptRpc = async (name, args) => {
    calls.push(name);
    equal(args.p_account_id, cfg.accountId);
    equal(args.p_generation, 1);
    if (name === "claim_waha_receipt") return { data: f.claim, error: null };
    equal(args.p_id, f.claim.id);
    equal(args.p_attempt, 1);
    if (name === "finish_waha_receipt") completion = args.p_disposition;
    return { data: true, error: null };
  };
  const http: HttpClient = async (url, init) => {
    const path = new URL(url).pathname;
    calls.push(String(init.method) + " " + path);
    if (path === "/api/sessions/fixture") {
      return Response.json({
        name: "fixture",
        status: "WORKING",
        engine: { engine: "GOWS" },
        me: { id: cfg.accountId },
      });
    }
    if (path.endsWith("/timelock")) return Response.json({ isActive: false });
    if (path.endsWith("/capping")) {
      return Response.json({ cappingStatus: "NONE" });
    }
    equal(path, "/api/sendFile");
    const body = JSON.parse(String(init.body));
    equal(body.file.data, btoa(new TextDecoder().decode(f.bytes)));
    return Response.json({ id: "fixture_id" });
  };
  equal(
    await runWahaReceiptWorker(cfg, rpc, async () => f.bytes, http),
    "submitted",
  );
  equal(calls, [
    "claim_waha_receipt",
    "GET /api/sessions/fixture",
    "GET /api/sessions/fixture/timelock",
    "GET /api/sessions/fixture/capping",
    "admit_waha_receipt",
    "POST /api/sendFile",
    "finish_waha_receipt",
  ]);
  equal(completion, "submitted");
});
Deno.test("unknown claim result never reaches transport", async () => {
  let rejected = false;
  try {
    await runWahaReceiptWorker(
      cfg,
      async () => ({ data: null, error: { message: "fixture" } }),
      async () => {
        throw Error("Unexpected load");
      },
      async () => {
        throw Error("Unexpected HTTP");
      },
    );
  } catch {
    rejected = true;
  }
  equal(rejected, true);
});

Deno.test("confirmed message cap persists an account hold before any send admission", async () => {
  const f = await fixture();
  for (
    const [status, shouldPersist] of [["CAPPED", true], [
      "FIRST_WARNING",
      false,
    ], ["FUTURE_STATE", false]] as const
  ) {
    const calls: string[] = [];
    const rpc: ReceiptRpc = async (name, args) => {
      calls.push(name);
      switch (name) {
        case "claim_waha_receipt":
          return { data: f.claim, error: null };
        case "ingest_gtr_waha_event":
          equal(args.p_event, {
            kind: "hold",
            key: "fixture:preflight-message-cap",
          });
          return { data: "stored", error: null };
        case "finish_waha_receipt":
          equal(args.p_disposition, "hold");
          return { data: true, error: null };
        default:
          throw Error("Unexpected admission");
      }
    };
    const http: HttpClient = async (url) => {
      const path = new URL(url).pathname;
      if (path.endsWith("/timelock")) return Response.json({ isActive: false });
      if (path.endsWith("/capping")) {
        return Response.json({ cappingStatus: status });
      }
      equal(path, "/api/sessions/fixture");
      return Response.json({
        name: cfg.session,
        status: "WORKING",
        engine: { engine: "GOWS" },
        me: { id: cfg.accountId },
      });
    };
    equal(
      await runWahaReceiptWorker(cfg, rpc, async () => f.bytes, http),
      "hold",
    );
    equal(calls, [
      "claim_waha_receipt",
      ...(shouldPersist ? ["ingest_gtr_waha_event"] : []),
      "finish_waha_receipt",
    ]);
  }
});
