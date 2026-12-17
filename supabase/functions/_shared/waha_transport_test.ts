import {
  encodeWahaMedia,
  type HttpClient,
  submitWahaCandidate,
  type WahaIntent,
} from "./waha_transport.ts";
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw Error("Assertion failed: " + JSON.stringify(a));
  }
}
const cfg = {
  origin: "https://waha.invalid",
  apiKey: "synthetic-key",
  session: "test",
  accountId: "263700000001@c.us",
};
const intent: WahaIntent = {
  recipient: "+263770000000",
  purpose: "transactional_receipt",
  consentVerified: true,
  content: { kind: "text", text: "Synthetic receipt" },
};
function mock(overrides: Record<string, unknown> = {}, errorPost = false) {
  const calls: { path: string; method: string; body: unknown }[] = [];
  const http: HttpClient = (url, init) => {
    const path = new URL(url).pathname;
    calls.push({
      path,
      method: init.method!,
      body: init.body ? JSON.parse(String(init.body)) : null,
    });
    equal(init.redirect, "error");
    equal((init.headers as Record<string, string>)["X-Api-Key"], cfg.apiKey);
    if (errorPost && init.method === "POST") {
      return Promise.reject(Error("synthetic timeout"));
    }
    const responses: Record<string, unknown> = {
      "/api/sessions/test": {
        name: "test",
        status: "WORKING",
        engine: { engine: "GOWS" },
        me: { id: cfg.accountId },
      },
      "/api/sessions/test/timelock": { isActive: false },
      "/api/sessions/test/capping": { cappingStatus: "NONE" },
      "/api/sendText": { id: "synthetic-id" },
      "/api/sendFile": { id: "synthetic-pdf" },
      ...overrides,
    };
    const value = responses[path];
    return Promise.resolve(
      value instanceof Response ? value : Response.json(value),
    );
  };
  return { http, calls };
}
Deno.test("consented text submits exactly once", async () => {
  const m = mock();
  equal(await submitWahaCandidate(cfg, intent, m.http, async () => true), {
    disposition: "submitted",
    messageId: "synthetic-id",
  });
  equal(m.calls.filter((c) => c.method === "POST"), [{
    path: "/api/sendText",
    method: "POST",
    body: {
      session: "test",
      chatId: "263770000000@c.us",
      text: "Synthetic receipt",
      linkPreview: false,
      linkPreviewHighQuality: false,
    },
  }]);
});
Deno.test("document bytes never use external URL", async () => {
  const m = mock();
  const bytes = new TextEncoder().encode("%PDF-synthetic");
  equal(
    await submitWahaCandidate(
      cfg,
      {
        ...intent,
        content: {
          kind: "pdf",
          bytes,
          filename: "receipt.pdf",
          caption: "Receipt",
        },
      },
      m.http,
      async () => true,
    ),
    { disposition: "submitted", messageId: "synthetic-pdf" },
  );
  equal(m.calls.at(-1)?.body, {
    session: "test",
    chatId: "263770000000@c.us",
    caption: "Receipt",
    file: {
      filename: "receipt.pdf",
      mimetype: "application/pdf",
      data: btoa("%PDF-synthetic"),
    },
  });
});
Deno.test("no consent or invalid recipient never calls provider", async () => {
  for (
    const candidate of [{ ...intent, consentVerified: false }, {
      ...intent,
      recipient: "0770000000",
    }]
  ) {
    const m = mock();
    equal(
      (await submitWahaCandidate(cfg, candidate, m.http, async () => true))
        .disposition,
      "hold",
    );
    equal(m.calls.length, 0);
  }
});
Deno.test("restricted, unknown, wrong engine and failed states hold before sending", async () => {
  for (
    const overrides of [
      { "/api/sessions/test/timelock": { isActive: true } },
      { "/api/sessions/test/timelock": {} },
      { "/api/sessions/test/capping": { cappingStatus: "CAPPED" } },
      { "/api/sessions/test/capping": { cappingStatus: "FUTURE_VALUE" } },
      {
        "/api/sessions/test": {
          name: "test",
          status: "WORKING",
          engine: { engine: "NOWEB" },
        },
      },
      {
        "/api/sessions/test": {
          name: "test",
          status: "FAILED",
          engine: { engine: "GOWS" },
        },
      },
    ]
  ) {
    const m = mock(overrides);
    equal(
      (await submitWahaCandidate(cfg, intent, m.http, async () => true))
        .disposition,
      "hold",
    );
    equal(m.calls.filter((c) => c.method === "POST").length, 0);
  }
});
Deno.test("unknown submission is not retried", async () => {
  for (
    const m of [
      mock({}, true),
      mock({ "/api/sendText": {} }),
      mock({ "/api/sendText": new Response("unavailable", { status: 503 }) }),
    ]
  ) {
    equal(
      (await submitWahaCandidate(cfg, intent, m.http, async () => true))
        .disposition,
      "uncertain",
    );
    equal(m.calls.filter((c) => c.method === "POST").length, 1);
  }
});
Deno.test("oversized responses hold before send", async () => {
  const m = mock({
    "/api/sessions/test": Response.json({ padding: "x".repeat(70000) }),
  });
  equal(
    (await submitWahaCandidate(cfg, intent, m.http, async () => true))
      .disposition,
    "hold",
  );
  equal(m.calls.length, 1);
});
Deno.test("invalid PDF or insecure origin cannot send", async () => {
  const m = mock();
  equal(
    (await submitWahaCandidate(
      cfg,
      {
        ...intent,
        content: {
          kind: "pdf",
          bytes: new Uint8Array([1]),
          filename: "receipt.pdf",
          caption: "",
        },
      },
      m.http,
      async () => true,
    )).disposition,
    "hold",
  );
  equal(
    (await submitWahaCandidate(
      { ...cfg, origin: "http://waha.invalid" },
      intent,
      m.http,
      async () => true,
    )).disposition,
    "hold",
  );
  equal(m.calls.length, 0);
});

Deno.test("native and portable media encoders preserve every byte", () => {
  for (const length of [0, 1, 2, 3, 8191, 8192, 8193, 65537]) {
    const bytes = Uint8Array.from({ length }, (_, i) => i % 256);
    equal(encodeWahaMedia(bytes), encodeWahaMedia(bytes, false));
    equal(atob(encodeWahaMedia(bytes)).length, length);
  }
});

Deno.test("admission runs after preflight and denial never sends", async () => {
  const m = mock();
  let admissions = 0;
  const result = await submitWahaCandidate(cfg, intent, m.http, async () => {
    admissions++;
    equal(m.calls.map((c) => c.method), ["GET", "GET", "GET"]);
    return false;
  });
  equal(result, { disposition: "hold", reason: "ADMISSION_NOT_CONFIRMED" });
  equal(admissions, 1);
  equal(m.calls.length, 3);
});

Deno.test("wrong or unknown linked account is held before admission", async () => {
  for (const me of [null, {}, { id: "263700000002@c.us" }]) {
    const m = mock({
      "/api/sessions/test": {
        name: "test",
        status: "WORKING",
        engine: { engine: "GOWS" },
        me,
      },
    });
    const result = await submitWahaCandidate(cfg, intent, m.http, async () => {
      throw Error("unexpected admission");
    });
    equal(result, {
      disposition: "hold",
      reason: "ACCOUNT_IDENTITY_NOT_CONFIRMED",
    });
    equal(m.calls.map((c) => c.method), ["GET"]);
  }
});

Deno.test("stalled provider response body holds before submission", async () => {
  let cancelled = false;
  const m = mock({
    "/api/sessions/test": new Response(
      new ReadableStream({
        cancel() {
          cancelled = true;
        },
      }),
    ),
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    equal(
      (await submitWahaCandidate(cfg, intent, m.http, async () => true, 30))
        .disposition,
      "hold",
    );
    equal(m.calls.length, 1);
    equal(cancelled, true);
  } finally {
    clearTimeout(keepAlive);
  }
});
Deno.test("late admission cannot initiate a submission", async () => {
  const m = mock();
  let release: (value: boolean) => void = () => {};
  const pending = new Promise<boolean>((resolve) => {
    release = resolve;
  });
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    equal(
      (await submitWahaCandidate(cfg, intent, m.http, () => pending, 50))
        .disposition,
      "hold",
    );
    release(true);
    await Promise.resolve();
    equal(m.calls.filter((c) => c.method === "POST").length, 0);
  } finally {
    release(false);
    clearTimeout(keepAlive);
  }
});
Deno.test("stalled submission is uncertain and never retried", async () => {
  const m = mock();
  let sends = 0;
  const http: HttpClient = (url, init) => {
    if (init.method !== "POST") return m.http(url, init);
    sends++;
    return new Promise<Response>(() => {});
  };
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    equal(
      (await submitWahaCandidate(cfg, intent, http, async () => true, 100))
        .disposition,
      "uncertain",
    );
    equal(sends, 1);
  } finally {
    clearTimeout(keepAlive);
  }
});
Deno.test("customer support preserves the exact verified direct address", async () => {
  for (const recipient of ["650987@lid", "263770000000@c.us"]) {
    const m = mock();
    const candidate: WahaIntent = {
      ...intent,
      purpose: "customer_support",
      recipient,
    };
    equal(
      (await submitWahaCandidate(cfg, candidate, m.http, async () => true))
        .disposition,
      "submitted",
    );
    equal((m.calls.at(-1)?.body as { chatId: string }).chatId, recipient);
  }
  for (
    const candidate of [
      { ...intent, recipient: "650987@lid" },
      {
        ...intent,
        purpose: "customer_support" as const,
        recipient: "650987@g.us",
      },
    ]
  ) {
    const m = mock();
    equal(
      (await submitWahaCandidate(cfg, candidate, m.http, async () => true))
        .disposition,
      "hold",
    );
    equal(m.calls.length, 0);
  }
});
