import {
  advanceWahaAck,
  normalizeAuthenticatedWahaEvent,
  verifyWahaEvent,
} from "./waha_event.ts";
const cfg = {
  key: "synthetic-test-key-not-a-real-credential",
  session: "test",
  accountId: "263700000001@c.us",
};
const now = 1800000000000;
const envelope = {
  id: "evt_synthetic",
  timestamp: now,
  session: "test",
  engine: "GOWS",
  me: { id: cfg.accountId },
  event: "message.ack",
  payload: {
    id: "true_12345678@lid_TEST",
    from: "12345678@lid",
    fromMe: true,
    participant: null,
    ack: 3,
    ackName: "READ",
  },
};
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) {
    throw Error("Mismatch: " + JSON.stringify(a));
  }
}
async function sign(value: unknown) {
  const raw = new TextEncoder().encode(JSON.stringify(value));
  const key = await crypto.subtle.importKey(
    "raw",
    new TextEncoder().encode(cfg.key),
    { name: "HMAC", hash: "SHA-512" },
    false,
    ["sign"],
  );
  const signature = new Uint8Array(await crypto.subtle.sign("HMAC", key, raw));
  const headers = new Headers({
    "X-Webhook-Hmac-Algorithm": "sha512",
    "X-Webhook-Hmac": Array.from(
      signature,
      (b) => b.toString(16).padStart(2, "0"),
    ).join(""),
  });
  return { raw, headers };
}
async function verify(value: unknown) {
  const { raw, headers } = await sign(value);
  return verifyWahaEvent(raw, headers, cfg, now);
}
Deno.test("signed direct receipt maps read and is monotonic", async () => {
  equal(await verify(envelope), {
    kind: "ack",
    key: "test:true_12345678@lid_TEST:read",
    messageId: "true_12345678@lid_TEST",
    stage: "read",
  });
  equal(advanceWahaAck("read", "delivered"), "read");
  equal(advanceWahaAck(null, "delivered"), "delivered");
});
Deno.test("wrong or tampered signature denied", async () => {
  const { raw, headers } = await sign(envelope);
  equal(
    await verifyWahaEvent(raw, headers, { ...cfg, key: cfg.key + "x" }, now),
    null,
  );
  raw[0] ^= 1;
  equal(await verifyWahaEvent(raw, headers, cfg, now), null);
});
Deno.test("wrong session, engine, stale signed event and inconsistent ack denied", async () => {
  for (
    const event of [
      { ...envelope, session: "other" },
      { ...envelope, engine: "NOWEB" },
      { ...envelope, timestamp: now - 300001 },
      { ...envelope, payload: { ...envelope.payload, ack: 2 } },
    ]
  ) equal(await verify(event), null);
});
Deno.test("group and own messages cannot enter bot", async () => {
  for (const from of ["123@g.us", "123@newsletter"]) {
    equal(
      await verify({
        ...envelope,
        event: "message",
        payload: {
          id: "message",
          from,
          fromMe: false,
          hasMedia: false,
          body: "Hello",
        },
      }),
      null,
    );
  }
  equal(
    await verify({
      ...envelope,
      event: "message",
      payload: {
        id: "message",
        from: "123@lid",
        fromMe: true,
        hasMedia: false,
        body: "Hello",
      },
    }),
    null,
  );
});
Deno.test("direct inbound text normalises stable dedup key", async () => {
  const event = {
    ...envelope,
    event: "message",
    payload: {
      id: "inbound",
      from: "123@lid",
      fromMe: false,
      hasMedia: false,
      body: "Hello",
    },
  };
  equal(await verify(event), {
    kind: "inbound",
    key: "test:inbound",
    messageId: "inbound",
    sender: "123@lid",
    text: "Hello",
  });
  equal(await verify({ ...event, id: "evt_retry" }), await verify(event));
});
Deno.test("ambiguous and restricted session events only hold", async () => {
  for (
    const data of [{}, {
      reachoutTimelock: { isActive: true },
      messageCapping: { cappingStatus: "NONE" },
    }]
  ) {
    equal(
      await verify({
        ...envelope,
        event: "session.status",
        payload: { name: "test", status: "WORKING", data },
      }),
      { kind: "hold", key: "test:evt_synthetic" },
    );
  }
  equal(
    await verify({
      ...envelope,
      event: "session.status",
      payload: {
        name: "test",
        status: "WORKING",
        data: {
          reachoutTimelock: { isActive: false },
          messageCapping: { cappingStatus: "NONE" },
        },
      },
    }),
    null,
  );
});

Deno.test("signed acknowledgements from relinked or unknown accounts cannot update delivery", async () => {
  for (const me of [null, {}, { id: "263700000002@c.us" }]) {
    equal(await verify({ ...envelope, me }), null);
    equal(
      await verify({
        ...envelope,
        me,
        event: "session.status",
        payload: {
          name: "test",
          status: "WORKING",
          data: {
            reachoutTimelock: { isActive: false },
            messageCapping: { cappingStatus: "NONE" },
          },
        },
      }),
      { kind: "hold", key: "test:evt_synthetic" },
    );
  }
});
Deno.test("status evidence from the signed me record cannot suppress a hold", async () => {
  const clear = {
    id: cfg.accountId,
    reachoutTimelock: { isActive: false },
    messageCapping: { cappingStatus: "NONE" },
  };
  const base = {
    ...envelope,
    me: clear,
    event: "session.status",
    payload: { name: "test", status: "WORKING", data: null },
  };
  equal(await verify(base), null);
  equal(
    await verify({
      ...base,
      payload: {
        ...base.payload,
        data: { reachoutTimelock: { isActive: true } },
      },
    }),
    { kind: "hold", key: "test:evt_synthetic" },
  );
  equal(
    await verify({ ...base, payload: { ...base.payload, name: "other" } }),
    { kind: "hold", key: "test:evt_synthetic" },
  );
});

Deno.test("attachment triage strips captions, URLs and filenames from direct messages", () => {
  const cases = [
    ["image/jpeg", "image", "Customer sent an image."],
    ["audio/ogg; codecs=opus", "voice", "Customer sent an audio message."],
    ["application/pdf", "pdf", "Customer sent a PDF."],
    ["application/x-executable", "unsupported", "Customer sent an attachment."],
  ] as const;
  for (const [mimetype, attachment, text] of cases) {
    const event = {
      ...envelope,
      event: "message",
      payload: {
        id: "media-direct",
        from: "12345678@lid",
        fromMe: false,
        participant: null,
        hasMedia: true,
        body: "Untrusted caption",
        media: {
          mimetype,
          url: "https://fixture.invalid",
          filename: "private.pdf",
        },
      },
    };
    equal(normalizeAuthenticatedWahaEvent(event, cfg), {
      kind: "inbound",
      key: "test:media-direct",
      messageId: "media-direct",
      sender: "12345678@lid",
      text,
      attachment,
    });
    equal(
      normalizeAuthenticatedWahaEvent({
        ...event,
        payload: { ...event.payload, participant: "123@lid" },
      }, cfg),
      null,
    );
  }
});
