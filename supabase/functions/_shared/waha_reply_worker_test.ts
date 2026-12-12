import { type ReplyRpc, runWahaReplyWorker } from "./waha_reply_worker.ts";
import type { HttpClient } from "./waha_transport.ts";

const config = {
  session: "fixture",
  accountId: "12345@c.us",
  origin: "https://waha.invalid",
  apiKey: "synthetic-key",
};
const candidate = {
  id: "reply-id",
  recipient: "650987@lid",
  text: "Synthetic reply",
};

function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error("Unexpected fixture outcome: " + JSON.stringify(actual));
  }
}

function fixture(mode: "normal" | "ambiguous" | "restricted" | "stale") {
  const operations: string[] = [];
  const requests: string[] = [];
  const completions: Record<string, unknown>[] = [];
  let consumed = false;
  const rpc: ReplyRpc = async (name, args) => {
    operations.push(name);
    let data: unknown;
    switch (name) {
      case "next_gtr_waha_support_reply":
        data = consumed ? null : candidate;
        break;
      case "admit_gtr_waha_support_reply":
        data = mode === "stale" ? null : { ...candidate, token: "exclusive" };
        consumed = true;
        break;
      case "finish_gtr_waha_support_reply":
        completions.push(args);
        data = true;
        break;
      case "ingest_gtr_waha_event":
        equal(args.p_event, {
          kind: "hold",
          key: "fixture:preflight-timelock",
        });
        data = "stored";
        break;
      default:
        throw Error("Unexpected operation");
    }
    return { data, error: null };
  };
  const http: HttpClient = async (url, init) => {
    const path = new URL(url).pathname;
    requests.push(path);
    if (path === "/api/sessions/fixture") {
      return Response.json({
        name: config.session,
        status: "WORKING",
        engine: { engine: "GOWS" },
        me: { id: config.accountId },
      });
    }
    if (path.endsWith("/timelock")) {
      return Response.json({ isActive: mode === "restricted" });
    }
    if (path.endsWith("/capping")) {
      return Response.json({ cappingStatus: "NONE" });
    }
    equal(operations.at(-1), "admit_gtr_waha_support_reply");
    equal(init.method, "POST");
    equal(JSON.parse(String(init.body)), {
      session: config.session,
      chatId: candidate.recipient,
      text: candidate.text,
      linkPreview: false,
      linkPreviewHighQuality: false,
    });
    if (mode === "ambiguous") throw Error("Transport disconnected");
    return Response.json({ id: "provider-message" });
  };
  return {
    run: () => runWahaReplyWorker(config, 7, rpc, http),
    requests,
    operations,
    completions,
  };
}

Deno.test("reply worker persists exact provider ID and never replays admitted work", async () => {
  const test = fixture("normal");
  equal(await test.run(), "submitted");
  equal(await test.run(), "empty");
  equal(test.requests.filter((path) => path === "/api/sendText").length, 1);
  equal(test.completions, [{
    p_intent_id: candidate.id,
    p_token: "exclusive",
    p_provider_message_id: "provider-message",
  }]);
});

Deno.test("reply worker records uncertain submission without a second POST", async () => {
  const test = fixture("ambiguous");
  equal(await test.run(), "uncertain");
  equal(await test.run(), "empty");
  equal(test.requests.filter((path) => path === "/api/sendText").length, 1);
  equal(test.completions, [{
    p_intent_id: candidate.id,
    p_token: "exclusive",
  }]);
});

Deno.test("a restriction latches the account and stale admission cannot send", async () => {
  const restricted = fixture("restricted");
  equal(await restricted.run(), "hold");
  equal(restricted.operations, [
    "next_gtr_waha_support_reply",
    "ingest_gtr_waha_event",
  ]);
  const stale = fixture("stale");
  equal(await stale.run(), "hold");
  equal(stale.operations, [
    "next_gtr_waha_support_reply",
    "admit_gtr_waha_support_reply",
  ]);
  equal(
    [...stale.requests, ...restricted.requests].includes("/api/sendText"),
    false,
  );
});
