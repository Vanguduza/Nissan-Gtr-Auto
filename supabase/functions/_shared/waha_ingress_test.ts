import { acceptWahaWebhook, createWahaWebhookHandler } from "./waha_ingress.ts";
import { MAX_WAHA_EVENT_BODY, type WahaEvent } from "./waha_event.ts";
const cfg = {
  key: "synthetic-ingress-test-key-not-a-credential",
  session: "test",
  accountId: "263700000001@c.us",
};
const now = 1800000000000;
const envelope = {
  id: "evt_synthetic",
  session: "test",
  engine: "GOWS",
  me: { id: cfg.accountId },
  timestamp: now,
  event: "message",
  payload: {
    id: "synthetic-message",
    from: "12345678@lid",
    fromMe: false,
    hasMedia: false,
    body: "Test message",
  },
};
function equal(actual: unknown, expected: unknown) {
  if (JSON.stringify(actual) !== JSON.stringify(expected)) {
    throw Error("Mismatch: " + JSON.stringify(actual));
  }
}
async function request(value: unknown, secret = cfg.key) {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(secret),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const sig = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  return new Request("https://fixture.invalid/webhook", {
    method: "POST",
    body: raw,
    headers: {
      "Content-Type": "application/json",
      "X-Webhook-Hmac-Algorithm": "sha512",
      "X-Webhook-Hmac": Array.from(sig, (b) => b.toString(16).padStart(2, "0"))
        .join(""),
    },
  });
}
Deno.test("intake acknowledges only after durable sink confirmation", async () => {
  const events: WahaEvent[] = [];
  const response = await acceptWahaWebhook(
    await request(envelope),
    cfg,
    async (e) => {
      events.push(e);
      return "stored";
    },
    now,
  );
  equal(response.status, 204);
  equal(events.length, 1);
  equal(events[0].key, "test:synthetic-message");
});
Deno.test("storage failure produces retryable response without exposing payload", async () => {
  const response = await acceptWahaWebhook(
    await request(envelope),
    cfg,
    () => Promise.reject(Error("private fixture data")),
    now,
  );
  equal(response.status, 503);
  equal(await response.text(), "");
});
Deno.test("duplicate acceptance and stable idempotency key", async () => {
  const keys = new Set<string>();
  let inserted = 0;
  const persist = async (e: WahaEvent) => {
    if (keys.has(e.key)) return "duplicate" as const;
    keys.add(e.key);
    inserted++;
    return "stored" as const;
  };
  equal(
    (await acceptWahaWebhook(await request(envelope), cfg, persist, now))
      .status,
    204,
  );
  equal(
    (await acceptWahaWebhook(
      await request({ ...envelope, id: "evt_retry" }),
      cfg,
      persist,
      now,
    )).status,
    204,
  );
  equal(inserted, 1);
});
Deno.test("invalid signature cannot reach sink", async () => {
  const response = await acceptWahaWebhook(
    await request(envelope, cfg.key + "wrong"),
    cfg,
    () => {
      throw Error("unexpected sink call");
    },
    now,
  );
  equal(response.status, 401);
});
Deno.test("authenticated unsupported events are acknowledged without enqueue", async () => {
  const response = await acceptWahaWebhook(
    await request({ ...envelope, event: "message.reaction" }),
    cfg,
    () => {
      throw Error("unexpected sink call");
    },
    now,
  );
  equal(response.status, 204);
});
Deno.test("oversized declared body and streaming body rejected", async () => {
  for (const declared of [true, false]) {
    const headers = new Headers({ "Content-Type": "application/json" });
    if (declared) {
      headers.set("content-length", String(MAX_WAHA_EVENT_BODY + 1));
    }
    const stream = new ReadableStream<Uint8Array>({
      start(c) {
        c.enqueue(new Uint8Array(MAX_WAHA_EVENT_BODY));
        c.enqueue(new Uint8Array([1]));
        c.close();
      },
    });
    const response = await acceptWahaWebhook(
      new Request("https://fixture.invalid/webhook", {
        method: "POST",
        headers,
        body: stream,
      }),
      cfg,
      () => {
        throw Error("unexpected sink call");
      },
      now,
    );
    equal(response.status, 413);
  }
});
Deno.test("method and content-type guards", async () => {
  const sink = () => {
    throw Error("unexpected sink call");
  };
  equal(
    (await acceptWahaWebhook(
      new Request("https://fixture.invalid"),
      cfg,
      sink,
      now,
    )).status,
    405,
  );
  equal(
    (await acceptWahaWebhook(
      new Request("https://fixture.invalid", { method: "POST", body: "test" }),
      cfg,
      sink,
      now,
    )).status,
    415,
  );
});

Deno.test("signed message from a different linked account never reaches the sink", async () => {
  let writes = 0;
  const response = await acceptWahaWebhook(
    await request({ ...envelope, me: { id: "263700000002@c.us" } }),
    cfg,
    async () => {
      writes++;
      return "stored";
    },
    now,
  );
  equal(response.status, 204);
  equal(writes, 0);
});

Deno.test("stalled body times out without persistence", async () => {
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    cancel() {
      cancelled = true;
    },
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    const response = await acceptWahaWebhook(
      new Request("https://fixture.invalid", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: stream,
      }),
      cfg,
      () => {
        throw Error("unexpected persistence");
      },
      now,
      30,
    );
    equal(response.status, 408);
    equal(cancelled, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
Deno.test("timed-out persistence retains capacity until actual settlement", async () => {
  let release: (result: "stored") => void = () => {};
  const pending = new Promise<"stored">((resolve) => {
    release = resolve;
  });
  let writes = 0;
  const handler = createWahaWebhookHandler(
    cfg,
    async (_event, signal) => {
      writes++;
      if (writes === 1) {
        equal(signal.aborted, false);
        return await pending;
      }
      return "stored";
    },
    1,
    100,
  );
  const event = { ...envelope, timestamp: Date.now() };
  const keepAlive = setTimeout(() => {}, 2000);
  try {
    equal((await handler(await request(event))).status, 503);
    equal(writes, 1);
    equal((await handler(await request(event))).status, 503);
    equal(writes, 1);
    release("stored");
    await new Promise((resolve) => setTimeout(resolve, 0));
    equal((await handler(await request(event))).status, 204);
    equal(writes, 2);
  } finally {
    release("stored");
    clearTimeout(keepAlive);
  }
});
