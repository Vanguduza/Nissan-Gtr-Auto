/** Real Deno HTTP entrypoints against disposable PostgreSQL/PostgREST. */
import {
  readBoundedReceipt,
  runWahaReceiptWorker,
} from "../functions/_shared/waha_receipt_worker.ts";

import { runWahaReplyWorker } from "../functions/_shared/waha_reply_worker.ts";

const restOrigin = new URL(Deno.args[0]);
const storageOrigin = Deno.args[1] ? new URL(Deno.args[1]) : null;
const meiliOrigin = Deno.args[2] ? new URL(Deno.args[2]) : null;
const fixtureSecret = Deno.env.get("GTR_WAHA_HTTP_FIXTURE_SECRET");
if (!fixtureSecret || fixtureSecret.length < 32) {
  throw Error("Missing fixture key");
}
for (const origin of [restOrigin, storageOrigin, meiliOrigin]) {
  if (!origin) continue;
  const [first, second] = origin.hostname.split(".").map(Number);
  const privateIp = first === 10 ||
    (first === 172 && second >= 16 && second <= 31) ||
    (first === 192 && second === 168);
  if (
    origin.protocol !== "http:" || !privateIp || origin.username ||
    origin.password
  ) {
    throw Error("Expected the disposable Docker bridge endpoint");
  }
}

const encoder = new TextEncoder();
const binding = {
  p_session: "fixture",
  p_account_id: "111@c.us",
  p_generation: 1,
};
const webhookKey = crypto.randomUUID() + crypto.randomUUID();
const workerKey = crypto.randomUUID();
const servers: Array<
  { address: string; server: Deno.HttpServer<Deno.NetAddr> }
> = [];
const serve = Deno.serve;

function listen(handler: Deno.ServeHandler<Deno.NetAddr>) {
  const server = serve(
    { hostname: "127.0.0.1", port: 0, onListen() {} },
    handler,
  );
  const address = "http://127.0.0.1:" + server.addr.port;
  const binding = { address, server };
  servers.push(binding);
  return binding;
}

function base64url(value: Uint8Array): string {
  return btoa(String.fromCharCode(...value)).replaceAll("+", "-").replaceAll(
    "/",
    "_",
  ).replace(/=+$/, "");
}

async function signature(
  hash: "SHA-256" | "SHA-512",
  secret: string,
  input: string,
) {
  const key = await crypto.subtle.importKey(
    "raw",
    encoder.encode(secret),
    { name: "HMAC", hash },
    false,
    ["sign"],
  );
  return new Uint8Array(
    await crypto.subtle.sign("HMAC", key, encoder.encode(input)),
  );
}

function equal(label: string, actual: unknown, expected: unknown) {
  if (actual !== expected) {
    throw Error(label + " returned " + JSON.stringify(actual));
  }
  console.log("PASS " + label);
}

async function jwt(claims: Record<string, string>) {
  const unsigned = [
    { alg: "HS256", typ: "JWT" },
    { ...claims, exp: Math.floor(Date.now() / 1000) + 300 },
  ].map((item) => base64url(encoder.encode(JSON.stringify(item)))).join(".");
  return unsigned + "." +
    base64url(await signature("SHA-256", fixtureSecret!, unsigned));
}
const token = await jwt({ role: "service_role" });
const anonymous = await jwt({ role: "anon" });
const staff = await jwt({
  role: "authenticated",
  sub: "00000000-0000-4000-8000-000000000041",
  fixture_staff_role: "sales",
});
const admin = await jwt({
  role: "authenticated",
  sub: "00000000-0000-4000-8000-000000000042",
  fixture_staff_role: "admin",
});
const otherCustomer = await jwt({
  role: "authenticated",
  sub: "00000000-0000-4000-8000-000000000061",
});
const customer = await jwt({
  role: "authenticated",
  sub: "00000000-0000-4000-8000-000000000001",
});

async function rpc(
  name: string,
  args: Record<string, unknown>,
  identity = token,
  signal?: AbortSignal,
) {
  const response = await fetch(new URL("/rpc/" + name, restOrigin), {
    method: "POST",
    headers: {
      Authorization: "Bearer " + identity,
      "Content-Type": "application/json",
    },
    body: JSON.stringify(args),
    signal,
  });
  if (!response.ok) {
    throw Error("Unexpected fixture RPC status " + response.status);
  }
  return await response.json();
}

const proxy = listen((request) => {
  const path = new URL(request.url).pathname.match(
    /^\/rest\/v1\/rpc\/([a-z_]+)$/,
  );
  if (path && request.method === "POST") {
    return fetch(new URL("/rpc/" + path[1], restOrigin), request);
  }
  const object = new URL(request.url).pathname.match(
    /^\/storage\/v1(\/object\/authenticated\/customer-receipts\/[0-9a-f-]{36}\/[a-f0-9]{64}\.pdf)$/,
  );
  if (object && storageOrigin && request.method === "GET") {
    return fetch(new URL(object[1], storageOrigin), request);
  }
  return new Response(null, { status: 404 });
});

Deno.env.set("SUPABASE_URL", proxy.address);
Deno.env.set("SUPABASE_ANON_KEY", anonymous);
Deno.env.set("SUPABASE_SERVICE_ROLE_KEY", token);
Deno.env.set("WAHA_WEBHOOK_ENABLED", "true");
Deno.env.set("WAHA_WEBHOOK_HMAC_KEY", webhookKey);
Deno.env.set("WAHA_SUPPORT_DRAFTS_ENABLED", "true");
Deno.env.set("WORKER_SHARED_SECRET", workerKey);
Deno.env.set("WAHA_SESSION", binding.p_session);
Deno.env.set("WAHA_ACCOUNT_ID", binding.p_account_id);
Deno.env.set("WAHA_ACCOUNT_GENERATION", String(binding.p_generation));

async function prepareRetailIndex(origin: URL) {
  const secret = Deno.env.get("GTR_WAHA_MEILI_FIXTURE_SECRET");
  if (!secret) throw Error("Missing retail-index fixture credential");

  const headers = {
    Authorization: "Bearer " + secret,
    "Content-Type": "application/json",
  };
  const documents = await fetch(
    new URL("/indexes/storefront_retail/documents?primaryKey=id", origin),
    {
      method: "POST",
      headers,
      body: JSON.stringify([
        {
          id: "00000000-0000-4000-8000-000000000051",
          title: "Synthetic oil element",
        },
        {
          id: "00000000-0000-4000-8000-000000000052",
          title: "Quarantined oil element",
        },
      ]),
    },
  );
  if (!documents.ok) throw Error("Could not load retail-index fixtures");
  const { taskUid } = await documents.json();
  for (let attempt = 0; attempt < 40; attempt++) {
    const task = await fetch(new URL("/tasks/" + taskUid, origin), { headers });
    if (!task.ok) throw Error("Retail-index task unavailable");
    const state = (await task.json()).status;
    if (state === "succeeded") break;
    if (state === "failed" || state === "canceled" || attempt === 39) {
      throw Error("Retail-index fixture did not load");
    }
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  const searchKey = await fetch(new URL("/keys", origin), {
    method: "POST",
    headers,
    body: JSON.stringify({
      actions: ["search"],
      indexes: ["storefront_retail"],
      expiresAt: null,
    }),
  });
  if (!searchKey.ok) {
    throw Error("Read-only retail-index fixture key not created");
  }
  Deno.env.set("MEILI_HOST", origin.origin);
  Deno.env.set("MEILI_RETAIL_SEARCH_KEY", (await searchKey.json()).key);
  Deno.env.set("WAHA_SUPPORT_RETAIL_INDEX_ENABLED", "true");
}

try {
  // Keep the production entrypoints and their handlers intact. Only redirect
  // their listeners to independent ephemeral loopback addresses.
  Deno.serve = ((handler: Deno.ServeHandler<Deno.NetAddr>) =>
    listen(handler).server) as typeof Deno.serve;
  await import("../functions/waha-webhook/index.ts");
  await import("../functions/process-waha-support-drafts/index.ts");
  await import("../functions/storefront-assistant/index.ts");
  Deno.serve = serve;
  const [_, webhook, worker, storefront] = servers;
  if (!webhook || !worker || !storefront) {
    throw Error("An Edge entrypoint did not listen");
  }

  const body = JSON.stringify({
    id: "fixture-edge-event",
    session: binding.p_session,
    engine: "GOWS",
    me: { id: binding.p_account_id },
    timestamp: Date.now(),
    event: "message",
    payload: {
      id: "fixture-edge-message",
      from: "987@lid",
      fromMe: false,
      hasMedia: false,
      body: "Do you stock an oil filter?",
    },
  });
  const hex = (bytes: Uint8Array) =>
    Array.from(bytes, (byte) =>
      byte.toString(16).padStart(2, "0")).join("");
  const send = async (secret: string, eventBody = body) =>
    await fetch(webhook.address, {
      method: "POST",
      body: eventBody,
      headers: {
        "X-Webhook-Hmac-Algorithm": "sha512",
        "X-Webhook-Hmac": hex(await signature("SHA-512", secret, eventBody)),
        "Content-Type": "application/json",
      },
    });

  const startLink = () => rpc("start_gtr_waha_customer_link", {}, customer);
  const linkStatus = (identity = customer) =>
    rpc("get_my_gtr_waha_customer_link", {}, identity);
  equal(
    "verified first-party client can start a link",
    await rpc("can_start_gtr_waha_customer_link", {}, customer),
    true,
  );
  const [challenge] = await startLink();
  equal(
    "verified customer can start a WhatsApp challenge",
    /^GTR LINK [a-f0-9]{32}$/.test(challenge?.code),
    true,
  );
  const confirmation = { p_challenge_expires_at: challenge.expires_at };
  const confirmLink = (identity = customer) =>
    rpc("confirm_gtr_waha_customer_link", confirmation, identity);
  equal(
    "a second verified customer cannot read the challenge",
    (await linkStatus(otherCustomer)).length,
    0,
  );
  equal(
    "browser confirmation cannot precede signed WhatsApp proof",
    await confirmLink(),
    false,
  );

  const proofMessage = (
    eventId: string,
    code: string,
    account = binding.p_account_id,
  ) => {
    const proof = JSON.parse(body);
    proof.id = eventId;
    proof.me.id = account;
    proof.payload = {
      ...proof.payload,
      id: eventId,
      from: "650987@lid",
      body: code,
    };
    return JSON.stringify(proof);
  };
  const proof = proofMessage("fixture-link-proof", challenge.code);
  equal(
    "forged WhatsApp link proof denied",
    (await send(webhookKey + "wrong", proof)).status,
    401,
  );
  const misbound = proofMessage(
    "fixture-misbound-proof",
    challenge.code,
    "112@c.us",
  );
  equal(
    "signed proof on a different account is ignored",
    (await send(webhookKey, misbound)).status,
    204,
  );
  equal(
    "wrong-account proof leaves the challenge pending",
    (await linkStatus())[0]?.state,
    "awaiting_whatsapp",
  );
  equal(
    "malformed link proof is acknowledged without conversation intake",
    (await send(
      webhookKey,
      proofMessage("fixture-bad-link-proof", "GTR LINK malformed"),
    )).status,
    204,
  );
  equal(
    "signed WhatsApp link proof accepted",
    (await send(webhookKey, proof)).status,
    204,
  );
  equal(
    "signed link proof replay is idempotent",
    (await send(webhookKey, proof)).status,
    204,
  );
  equal(
    "link codes stay out of support conversation and draft intake",
    await rpc("next_gtr_waha_support_event", binding),
    null,
  );
  const [proven] = await linkStatus();
  equal(
    "browser sees only the masked proven contact",
    proven?.contact_suffix,
    "0987",
  );
  equal(
    "proof awaits explicit browser confirmation",
    proven?.state,
    "awaiting_confirmation",
  );
  equal(
    "a different verified customer cannot confirm proof",
    await confirmLink(otherCustomer),
    false,
  );
  equal("owner confirms the exact challenge", await confirmLink(), true);
  equal(
    "a linked customer is not offered a replacement challenge",
    await rpc("can_start_gtr_waha_customer_link", {}, customer),
    false,
  );
  equal(
    "identical confirmation retry returns the current link",
    await confirmLink(),
    true,
  );
  equal(
    "customer sees the verified link",
    (await linkStatus())[0]?.state,
    "linked",
  );
  equal(
    "linked customer cannot silently replace the sender",
    (await startLink()).length,
    0,
  );
  const linkedRequest = JSON.parse(body);
  linkedRequest.id = "fixture-staff-linked-reply";
  linkedRequest.payload.id = linkedRequest.id;
  linkedRequest.payload.from = "650987@lid";
  linkedRequest.payload.body = "Please reply with oil filter availability.";
  await new Promise((resolve) => setTimeout(resolve, 1100));
  linkedRequest.payload.timestamp = Math.floor(Date.now() / 1000);
  equal(
    "customer requests a staff reply through the verified contact",
    (await send(webhookKey, JSON.stringify(linkedRequest))).status,
    204,
  );
  const pendingReply = await rpc("next_gtr_waha_support_event", binding);
  equal(
    "linked request can be selected for review",
    pendingReply?.messageId,
    linkedRequest.id,
  );
  const draftText = "Please confirm your vehicle model and engine.";
  equal(
    "linked request has a review draft",
    await rpc("store_gtr_waha_support_draft", {
      ...binding,
      p_event_key: pendingReply.key,
      p_kind: "handoff",
      p_text: draftText,
      p_ownership_version: pendingReply.ownershipVersion,
    }),
    "stored",
  );
  const [replyThread] = await rpc("list_gtr_waha_support_conversation_page", {
    p_contact_suffix: "0987",
  }, staff);
  const [replyDraft] = await rpc("list_gtr_waha_support_messages", {
    p_conversation_id: replyThread.id,
  }, staff);
  const ownership = {
    p_conversation_id: replyThread.id,
    p_expected_version: replyThread.ownership_version,
  };
  const replyVersion = await rpc("set_gtr_waha_support_ownership", {
    ...ownership,
    p_take_over: true,
  }, staff);
  const intent = {
    p_draft_id: replyDraft.draft_id,
    p_expected_version: replyVersion,
  };
  const queueReply = (identity = staff, params = intent) =>
    rpc("queue_gtr_waha_support_reply", params, identity);
  equal("staff cannot queue an unapproved draft", await queueReply(), null);
  equal(
    "staff approves the exact linked customer reply",
    await rpc("approve_gtr_waha_support_draft", {
      ...intent,
      p_text: draftText,
    }, staff),
    true,
  );
  equal(
    "stale ownership cannot queue the approved reply",
    await queueReply(staff, {
      ...intent,
      p_expected_version: replyVersion - 1,
    }),
    null,
  );
  const replyIds = await Promise.all([
    queueReply(),
    queueReply(),
    queueReply(),
  ]);
  equal(
    "concurrent explicit queue requests create one durable intent",
    typeof replyIds[0] === "string" && new Set(replyIds).size === 1,
    true,
  );
  const admission = { ...binding, p_intent_id: replyIds[0] };
  equal(
    "stale account generation cannot admit a reply",
    await rpc(
      "admit_gtr_waha_support_reply",
      { ...admission, p_generation: binding.p_generation + 1 },
    ),
    null,
  );
  const admissions = await Promise.all(
    Array.from(
      { length: 3 },
      () => rpc("admit_gtr_waha_support_reply", admission),
    ),
  );
  const [granted] = admissions.filter(Boolean);
  equal(
    "only one concurrent worker obtains send admission",
    admissions.filter(Boolean).length,
    1,
  );
  equal(
    "worker receives only the pinned reply and recipient",
    JSON.stringify([
      granted.recipient,
      granted.text,
    ]),
    JSON.stringify(["650987@lid", draftText]),
  );
  const completion = { p_intent_id: replyIds[0], p_token: granted.token };
  equal(
    "a different admission token cannot finish the reply",
    await rpc(
      "finish_gtr_waha_support_reply",
      { ...completion, p_token: crypto.randomUUID() },
    ),
    false,
  );
  equal(
    "worker persists uncertainty after an ambiguous submission",
    await rpc(
      "finish_gtr_waha_support_reply",
      completion,
    ),
    true,
  );
  equal(
    "same uncertainty report is idempotent",
    await rpc(
      "finish_gtr_waha_support_reply",
      completion,
    ),
    true,
  );
  equal(
    "uncertain reply cannot be admitted again",
    await rpc(
      "admit_gtr_waha_support_reply",
      admission,
    ),
    null,
  );
  equal(
    "an uncertain reply cannot be rewritten as submitted",
    await rpc(
      "finish_gtr_waha_support_reply",
      { ...completion, p_provider_message_id: "new-provider-id" },
    ),
    false,
  );
  equal(
    "assigned staff can release the reply conversation",
    await rpc("set_gtr_waha_support_ownership", {
      ...ownership,
      p_expected_version: replyVersion,
      p_take_over: false,
    }, staff),
    replyVersion + 1,
  );
  equal(
    "released ownership cannot complete a queue retry",
    await queueReply(),
    null,
  );
  const publicProductId = "00000000-0000-4000-8000-000000000051";
  const enqueueNext = async (messageId: string, productId?: string) => {
    linkedRequest.id = messageId;
    linkedRequest.payload.id = messageId;
    linkedRequest.payload.timestamp = Math.floor(Date.now() / 1000);
    equal(
      "another linked support request is accepted",
      (await send(webhookKey, JSON.stringify(linkedRequest))).status,
      204,
    );
    const inbound = await rpc("next_gtr_waha_support_event", binding);
    equal(
      "new linked event is available for review",
      inbound?.messageId,
      messageId,
    );
    equal(
      "new linked request is drafted",
      await rpc("store_gtr_waha_support_draft", {
        ...binding,
        p_event_key: inbound.key,
        p_kind: productId ? "catalog" : "handoff",
        ...(productId ? { p_product_ids: [productId] } : {}),
        p_text: draftText,
        p_ownership_version: inbound.ownershipVersion,
      }),
      "stored",
    );
    const [latestDraft] = await rpc("list_gtr_waha_support_messages", {
      p_conversation_id: replyThread.id,
    }, staff);
    const version = await rpc("set_gtr_waha_support_ownership", {
      p_conversation_id: replyThread.id,
      p_expected_version: inbound.ownershipVersion,
      p_take_over: true,
    }, staff);
    const input = {
      p_draft_id: latestDraft.draft_id,
      p_expected_version: version,
    };
    equal(
      "staff approves the new exact reply",
      await rpc(
        "approve_gtr_waha_support_draft",
        { ...input, p_text: draftText },
        staff,
      ),
      true,
    );
    return { id: await queueReply(staff, input), version };
  };
  const toSubmit = await enqueueNext(
    "fixture-submit-linked-reply",
    publicProductId,
  );
  const linkedHistory = (identity = customer) =>
    rpc("list_my_gtr_waha_conversation", { p_limit: 12 }, identity);
  equal(
    "customer history hides review drafts and uncertain submissions",
    (await linkedHistory()).some((row: { direction: string }) =>
      row.direction === "support"
    ),
    false,
  );
  const [replyHealth] = await rpc("get_gtr_waha_staff_reply_health", {}, staff);
  equal(
    "reply metrics separate available work from uncertain and overdue",
    JSON.stringify([
      replyHealth.ready,
      replyHealth.uncertain,
      replyHealth.overdue,
    ]),
    JSON.stringify([1, 1, 0]),
  );
  const reviewIntent = {
    p_draft_id: replyDraft.draft_id,
    p_evidence_ref: "evidence:fixture-session-receipt",
  };
  const reviewUncertain = (identity = admin, input = reviewIntent) =>
    rpc("review_gtr_waha_reply_uncertainty", input, identity);
  let nonAdminDenied = false;
  try {
    await reviewUncertain(staff);
  } catch (error) {
    nonAdminDenied = String(error).includes("RPC status 403");
  }
  equal(
    "sales staff cannot record an operator reconciliation",
    nonAdminDenied,
    true,
  );
  equal(
    "admin can record an independent evidence reference",
    await reviewUncertain(),
    true,
  );
  equal("same evidence receipt is idempotent", await reviewUncertain(), true);
  equal(
    "independent evidence receipt is immutable",
    await reviewUncertain(admin, {
      ...reviewIntent,
      p_evidence_ref: "evidence:replacement-receipt",
    }),
    false,
  );
  const [afterReview] = await rpc("get_gtr_waha_staff_reply_health", {}, staff);
  equal(
    "reviewed uncertainties leave the operational review count",
    afterReview.uncertain,
    0,
  );
  equal(
    "reviewed reply is still counted as uncertain delivery",
    afterReview.reviewed_uncertain,
    1,
  );
  const reviewedHistory = await rpc("list_gtr_waha_support_messages", {
    p_conversation_id: replyThread.id,
  }, staff);
  equal(
    "review is visible as a distinct staff status",
    reviewedHistory.find(
      (item: { draft_id: string }) => item.draft_id === replyDraft.draft_id,
    )?.reply_status,
    "reviewed",
  );
  equal(
    "recording review never grants a second admission",
    await rpc(
      "admit_gtr_waha_support_reply",
      admission,
    ),
    null,
  );
  const currentReplyState = async () => {
    const [latest] = await rpc("list_gtr_waha_support_messages", {
      p_conversation_id: replyThread.id,
    }, staff);
    return latest.reply_status;
  };
  equal(
    "staff sees pending reply as queued",
    await currentReplyState(),
    "queued",
  );
  let providerPosts = 0;
  const runReply = (
    expectedText = draftText,
    providerId = "fixture-provider-reply",
  ) =>
    runWahaReplyWorker(
      {
        origin: "https://waha.invalid",
        apiKey: "synthetic-key",
        session: binding.p_session,
        accountId: binding.p_account_id,
      },
      binding.p_generation,
      async (name, args, signal) => ({
        data: await rpc(name, args, token, signal),
        error: null,
      }),
      async (url, init) => {
        const path = new URL(url).pathname;
        if (path.endsWith("/fixture")) {
          return Response.json({
            name: binding.p_session,
            status: "WORKING",
            engine: { engine: "GOWS" },
            me: { id: binding.p_account_id },
          });
        }
        if (path.endsWith("/timelock")) {
          return Response.json({ isActive: false });
        }
        if (path.endsWith("/capping")) {
          return Response.json({ cappingStatus: "NONE" });
        }
        equal(
          "reply worker posts the approved text to the exact direct address",
          JSON.stringify(JSON.parse(String(init.body))),
          JSON.stringify({
            session: binding.p_session,
            chatId: "650987@lid",
            text: expectedText,
            linkPreview: false,
            linkPreviewHighQuality: false,
          }),
        );
        providerPosts++;
        return Response.json({ id: providerId });
      },
    );
  equal(
    "worker submits and records one reply through real PostgREST",
    await runReply(),
    "submitted",
  );
  equal("submitted reply leaves the pending queue", await runReply(), "empty");
  equal("synthetic WAHA sees one reply POST", providerPosts, 1);
  const history = await linkedHistory();
  equal(
    "verified customer sees one accepted support message alongside inbound history",
    JSON.stringify(history.map((row: { direction: string }) => row.direction)),
    JSON.stringify(["support", "customer", "customer"]),
  );
  equal(
    "customer sees the exact accepted reply",
    history[0]?.message_text,
    draftText,
  );
  equal(
    "other customer does not receive outbound or inbound conversation",
    (await linkedHistory(otherCustomer)).length,
    0,
  );

  equal(
    "staff sees provider acceptance without claiming delivery",
    await currentReplyState(),
    "submitted",
  );
  const acknowledgement = {
    kind: "ack",
    key: binding.p_session + ":fixture-provider-reply:read",
    messageId: "fixture-provider-reply",
    stage: "read",
  };
  equal(
    "exact reply acknowledgement is written",
    await rpc("ingest_gtr_waha_event", {
      ...binding,
      p_event: acknowledgement,
    }),
    "stored",
  );
  equal(
    "staff sees monotonic read status by exact provider identity",
    await currentReplyState(),
    "read",
  );

  equal(
    "staff releases after the first reply",
    await rpc("set_gtr_waha_support_ownership", {
      p_conversation_id: replyThread.id,
      p_expected_version: toSubmit.version,
      p_take_over: false,
    }, staff),
    toSubmit.version + 1,
  );
  // Provider timestamps in webhook messages are given in whole seconds.
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const followUpId = "fixture-public-catalogue-follow-up";
  equal(
    "verified contact follow-up reaches durable inbox",
    (await send(
      webhookKey,
      JSON.stringify({
        ...linkedRequest,
        id: followUpId,
        payload: {
          ...linkedRequest.payload,
          id: followUpId,
          body: "Send me the product link again",
          timestamp: Math.floor(Date.now() / 1000),
        },
      }),
    )).status,
    204,
  );
  const catalogueContext = {
    ...binding,
    p_event_key: binding.p_session + ":" + followUpId,
    p_ownership_version: toSubmit.version + 1,
  };
  const lookupFollowUp = (input = catalogueContext, identity?: string) =>
    rpc("find_gtr_waha_catalogue_follow_up", input, identity);
  equal(
    "service resolves only the last submitted, exact product",
    await lookupFollowUp(),
    publicProductId,
  );
  equal(
    "stale ownership epoch cannot resolve product context",
    await lookupFollowUp({
      ...catalogueContext,
      p_ownership_version: toSubmit.version,
    }),
    null,
  );
  equal(
    "stale account generation cannot resolve product context",
    await lookupFollowUp({
      ...catalogueContext,
      p_generation: binding.p_generation + 1,
    }),
    null,
  );
  let peerContextDenied = false;
  try {
    await lookupFollowUp(catalogueContext, otherCustomer);
  } catch (error) {
    peerContextDenied = String(error).includes("RPC status 403");
  }
  equal(
    "other customer cannot invoke the context resolver",
    peerContextDenied,
    true,
  );
  const draftedFollowUp = await fetch(worker.address, {
    method: "POST",
    headers: { "X-Worker-Secret": workerKey },
  });
  equal(
    "signed follow-up produces a review-only catalogue draft",
    (await draftedFollowUp.json()).status,
    "stored",
  );
  const [followUpDraft] = await rpc("list_gtr_waha_support_messages", {
    p_conversation_id: replyThread.id,
  }, staff);
  equal(
    "draft contains the exact live public catalogue link",
    followUpDraft.draft_text?.includes("/parts/" + publicProductId),
    true,
  );
  equal(
    "follow-up review does not cause an outbound reply",
    await runReply(),
    "empty",
  );
  equal(
    "administrator enables automatic help in the isolated fixture",
    await rpc(
      "set_gtr_waha_automatic_help",
      { p_enabled: true },
      admin,
    ),
    true,
  );
  const automaticIncoming = {
    ...linkedRequest,
    id: "fixture-automatic-help",
    payload: {
      ...linkedRequest.payload,
      id: "fixture-automatic-help",
      body: "Help",
      timestamp: Math.floor(Date.now() / 1000),
    },
  };
  equal(
    "signed verified contact help request enters durable inbox",
    (await send(webhookKey, JSON.stringify(automaticIncoming))).status,
    204,
  );
  const autoDrafted = await fetch(worker.address, {
    method: "POST",
    headers: { "X-Worker-Secret": workerKey },
  });
  equal(
    "review worker stores automatic help workflow evidence",
    (await autoDrafted.json()).status,
    "stored",
  );
  const fixedHelp =
    "Tell us what part you need, for example: Do you have an oil filter? For fitment advice or order enquiries, ask for a team member.";
  equal(
    "automatic help uses the same governed WAHA worker",
    await runReply(fixedHelp, "fixture-automatic-provider-id"),
    "submitted",
  );
  equal("automatic help cannot submit again", await runReply(), "empty");
  equal("one human and one automatic synthetic submission", providerPosts, 2);
  equal(
    "administrator pauses the automatic fixture policy",
    await rpc(
      "set_gtr_waha_automatic_help",
      { p_enabled: false },
      admin,
    ),
    true,
  );
  const toRevoke = await enqueueNext("fixture-revoke-linked-reply");
  equal(
    "another customer cannot revoke the verified link",
    await rpc("revoke_my_gtr_waha_customer_link", {}, otherCustomer),
    false,
  );
  equal(
    "owner can revoke the verified link",
    await rpc("revoke_my_gtr_waha_customer_link", {}, customer),
    true,
  );
  equal(
    "revocation removes the active link from the owner view",
    (await linkStatus()).length,
    0,
  );
  equal("revoked proof cannot be confirmed again", await confirmLink(), false);
  equal(
    "revoked contact cannot be admitted even with unchanged staff ownership",
    await rpc(
      "admit_gtr_waha_support_reply",
      { ...binding, p_intent_id: toRevoke.id },
    ),
    null,
  );
  equal(
    "revoked contact leaves the pending reply queue",
    await runReply(),
    "empty",
  );
  equal(
    "revoked customer loses both conversation directions",
    (await linkedHistory()).length,
    0,
  );

  equal(
    "invalid webhook signature denied",
    (await send(webhookKey + "wrong")).status,
    401,
  );
  equal(
    "invalid webhook did not reach PostgreSQL",
    await rpc("next_gtr_waha_support_event", binding),
    null,
  );
  equal(
    "signed webhook accepted after commit",
    (await send(webhookKey)).status,
    204,
  );
  equal("signed webhook replay accepted", (await send(webhookKey)).status, 204);
  const event = await rpc("next_gtr_waha_support_event", binding);
  equal(
    "exact inbound message persisted",
    event?.messageId,
    "fixture-edge-message",
  );

  const unauthorised = await fetch(worker.address, { method: "POST" });
  equal("support worker refuses missing secret", unauthorised.status, 401);
  await unauthorised.body?.cancel();
  const reviewed = await fetch(worker.address, {
    method: "POST",
    headers: { "X-Worker-Secret": workerKey },
  });
  equal("authenticated support worker accepted", reviewed.status, 200);
  equal(
    "support worker persisted review draft",
    (await reviewed.json()).status,
    "stored",
  );
  equal(
    "duplicate webhook did not leave a second draft pending",
    await rpc("next_gtr_waha_support_event", binding),
    null,
  );

  const publicProducts = await rpc("list_public_storefront_products", {
    p_query: "oil filter",
  }, anonymous);
  equal(
    "actual anonymous retail RPC excludes quarantine stock",
    publicProducts.length,
    1,
  );
  equal(
    "public retrieval returns the saleable product",
    publicProducts[0]?.stock_item_id,
    "00000000-0000-4000-8000-000000000051",
  );
  equal(
    "public projection excludes raw OEM fields",
    "oem_part_number" in publicProducts[0],
    false,
  );
  const suggest = async (query: string) => {
    const response = await fetch(storefront.address + "?mode=suggest", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ query }),
    });
    if (!response.ok) throw Error("Storefront suggestion failed");
    return (await response.json()).matches;
  };
  const suggestions = await suggest("Do you stock an oil filter?");
  for (const query of ["Mune oil filter here?", "Ngicela i-oil filter"]) {
    equal(
      "localized storefront enquiry resolves the same live product",
      (await suggest(query))[0]?.id,
      publicProducts[0].stock_item_id,
    );
  }
  equal(
    "storefront natural-language suggestion shares the live public product",
    JSON.stringify(suggestions.map((product: { id: string }) => product.id)),
    JSON.stringify([publicProducts[0].stock_item_id]),
  );
  equal(
    "public storefront suggestion returns no private order data",
    (await suggest("Can you find my order?")).length,
    0,
  );
  const threads = await rpc("list_gtr_waha_support_conversation_page", {
    p_contact_suffix: "987",
  }, staff);
  const messages = await rpc("list_gtr_waha_support_messages", {
    p_conversation_id: threads[0]?.id,
  }, staff);
  equal(
    "natural-language enquiry produces a catalogue review draft",
    messages[0]?.draft_kind,
    "catalog",
  );
  equal(
    "saved draft cites the verified storefront link",
    messages[0]?.draft_text?.includes(
      "/parts/00000000-0000-4000-8000-000000000051",
    ),
    true,
  );
  equal(
    "saved draft excludes quarantine and private OEM evidence",
    /quarantined|private-oem/i.test(messages[0]?.draft_text),
    false,
  );

  equal(
    "staff retrieves durable evidence as a product UUID",
    JSON.stringify(messages[0]?.product_ids),
    JSON.stringify(["00000000-0000-4000-8000-000000000051"]),
  );

  if (meiliOrigin) {
    await prepareRetailIndex(meiliOrigin);
    const sqlOnly = await rpc("list_public_storefront_products", {
      p_query: "oil element",
    }, anonymous);
    equal(
      "indexed synonym has no direct storefront SQL match",
      sqlOnly.length,
      0,
    );
  }
  const followUp = JSON.stringify({
    ...JSON.parse(body),
    id: "fixture-edge-follow-up",
    payload: { ...JSON.parse(body).payload, id: "fixture-follow-up-message" },
  });
  equal(
    "related product enquiry was accepted",
    (await send(webhookKey, followUp)).status,
    204,
  );
  const followedUp = await fetch(worker.address, {
    method: "POST",
    headers: { "X-Worker-Secret": workerKey },
  });
  equal(
    "same conversation receives another verified draft",
    (await followedUp.json()).status,
    "stored",
  );
  if (meiliOrigin) {
    const indexed = await rpc("list_gtr_waha_support_messages", {
      p_conversation_id: threads[0]?.id,
    }, staff);
    equal(
      "real Meilisearch synonym supplied grounded catalogue evidence",
      indexed[0]?.draft_kind,
      "catalog",
    );
    equal(
      "live retail hydration dropped indexed quarantine stock",
      JSON.stringify(indexed[0]?.product_ids),
      JSON.stringify(["00000000-0000-4000-8000-000000000051"]),
    );
  }
  const activity = await rpc(
    "list_gtr_waha_catalogue_activity",
    { p_days: 7 },
    staff,
  );
  equal(
    "product-match activity counts distinct conversations",
    activity[0]?.conversations,
    2,
  );
  equal(
    "related messages remain visible as a separate measure",
    activity[0]?.messages,
    4,
  );

  const mediaEvent = JSON.parse(body);
  mediaEvent.id = "fixture-image-event";
  mediaEvent.payload = {
    id: "fixture-picture",
    from: "9009@lid",
    fromMe: false,
    hasMedia: true,
    body: "PRIVATE-UNTRUSTED-CAPTION",
    media: {
      mimetype: "image/jpeg",
      url: "https://fixture.invalid/private",
      filename: "sensitive.jpg",
    },
  };
  equal(
    "signed direct media notification is accepted",
    (await send(webhookKey, JSON.stringify(mediaEvent))).status,
    204,
  );
  const attachment = await rpc("next_gtr_waha_support_event", binding);
  equal(
    "media inbox projects only a fixed label and media category",
    JSON.stringify([
      attachment?.attachment,
      attachment?.text,
      attachment?.media,
    ]),
    JSON.stringify(["image", "Customer sent an image.", null]),
  );
  equal(
    "database rejects unexpected media metadata even for the service identity",
    await rpc(
      "ingest_gtr_waha_event",
      {
        ...binding,
        p_event: {
          kind: "inbound",
          key: "fixture:illegal-media",
          messageId: "illegal-media",
          sender: "9009@lid",
          text: "Customer sent an image.",
          attachment: "image",
          media: { url: "https://fixture.invalid/private" },
        },
      },
    ),
    "invalid",
  );
  const mediaDraftResponse = await fetch(worker.address, {
    method: "POST",
    headers: { "X-Worker-Secret": workerKey },
  });
  equal(
    "signed media notification creates a review-only draft",
    (await mediaDraftResponse.json()).status,
    "stored",
  );
  const [mediaThread] = await rpc("list_gtr_waha_support_conversation_page", {
    p_contact_suffix: "9009",
  }, staff);
  const [mediaEntry] = await rpc("list_gtr_waha_support_messages", {
    p_conversation_id: mediaThread.id,
  }, staff);
  equal(
    "staff sees an attachment handoff without the untrusted caption",
    JSON.stringify([
      mediaEntry.message_text,
      mediaEntry.draft_kind,
    ]),
    JSON.stringify(["Customer sent an image.", "handoff"]),
  );

  const quotationCases = [
    {
      name: "new quotation",
      contact: "9019",
      query:
        "Please prepare a quote for two bearings. Ref FIXTURE-QUOTE-PRIVATE",
      path: "/account/chat?kind=parts&subject=Quotation%20request",
    },
    {
      name: "existing quotation",
      contact: "9020",
      query: "Can I download my quotation FIXTURE-QUOTE-PRIVATE?",
      path: "/account/quotations",
    },
  ];
  for (const { name, contact, query, path } of quotationCases) {
    equal(
      "anonymous suggestion excludes " + name + " workflow data",
      (await suggest(query)).length,
      0,
    );
    const quotation = JSON.stringify({
      ...JSON.parse(body),
      id: "fixture-quotation-event-" + contact,
      payload: {
        ...JSON.parse(body).payload,
        id: "fixture-quotation-message-" + contact,
        from: contact + "@lid",
        body: query,
      },
    });
    equal(
      "signed " + name + " enquiry is accepted",
      (await send(webhookKey, quotation)).status,
      204,
    );
    const quotationWorker = await fetch(worker.address, {
      method: "POST",
      headers: { "X-Worker-Secret": workerKey },
    });
    equal(
      name + " enquiry persists a staff draft",
      (await quotationWorker.json()).status,
      "stored",
    );
    const [thread] = await rpc("list_gtr_waha_support_conversation_page", {
      p_contact_suffix: contact,
    }, staff);
    const [entry] = await rpc("list_gtr_waha_support_messages", {
      p_conversation_id: thread.id,
    }, staff);
    equal("staff sees the " + name + " handoff", entry.draft_kind, "handoff");
    equal(
      name + " draft links to the expected workflow",
      entry.draft_text?.split("\n").at(-1),
      "https://www.nissangtrauto.co.zw" + path,
    );
    equal(
      name + " draft excludes the customer reference",
      entry.draft_text?.includes("FIXTURE-QUOTE-PRIVATE"),
      false,
    );
  }

  if (storageOrigin) {
    const invoice = "00000000-0000-4000-8000-000000000012";
    const bytes = encoder.encode(
      "%PDF-1.4\n% synthetic receipt fixture\n%%EOF\n",
    );
    const digest = hex(
      new Uint8Array(await crypto.subtle.digest("SHA-256", bytes)),
    );
    const storagePath = invoice + "/" + digest + ".pdf";
    const headers = { Authorization: "Bearer " + token, apikey: token };
    const bucket = await fetch(new URL("/bucket", storageOrigin), {
      method: "POST",
      headers: { ...headers, "Content-Type": "application/json" },
      body: JSON.stringify({
        id: "customer-receipts",
        name: "customer-receipts",
        public: false,
      }),
    });
    if (!bucket.ok) {
      throw Error("Private bucket setup returned HTTP " + bucket.status);
    }
    await bucket.body?.cancel();

    for (
      const invoiceId of [
        invoice,
        ...["13", "14"].map((suffix) => invoice.slice(0, -2) + suffix),
      ]
    ) {
      const path = invoiceId + "/" + digest + ".pdf";
      const upload = await fetch(
        new URL("/object/customer-receipts/" + path, storageOrigin),
        {
          method: "POST",
          headers: { ...headers, "Content-Type": "application/pdf" },
          body: bytes,
        },
      );
      if (!upload.ok) {
        throw Error(
          "Private receipt fixture upload returned HTTP " + upload.status,
        );
      }
      await upload.body?.cancel();
    }

    const anonymous = await fetch(
      new URL("/object/public/customer-receipts/" + storagePath, storageOrigin),
    );
    equal("private receipt cannot be publicly downloaded", anonymous.ok, false);
    await anonymous.body?.cancel();
    const claim = {
      id: "00000000-0000-4000-8000-000000000032",
      attempt: 1,
      provider: "waha_gows" as const,
      session: binding.p_session,
      accountId: binding.p_account_id,
      generation: binding.p_generation,
      recipient: "+263700000000",
      artifactSha256: digest,
      storagePath,
      byteSize: bytes.length,
      caption: "Synthetic fixture",
    };
    const downloaded = await readBoundedReceipt(
      claim,
      2097152,
      proxy.address,
      token,
      fetch,
    );
    equal(
      "production receipt loader preserved private PDF bytes",
      hex(downloaded),
      hex(bytes),
    );
    let mismatchRejected = false;
    try {
      await readBoundedReceipt(
        { ...claim, byteSize: claim.byteSize - 1 },
        2097152,
        proxy.address,
        token,
        fetch,
      );
    } catch {
      mismatchRejected = true;
    }
    equal(
      "receipt loader rejects an invalid claimed size",
      mismatchRejected,
      true,
    );

    const providerId = "true_263700000000@c.us_FIXTURE";
    const config = {
      origin: "https://waha-fixture.invalid",
      apiKey: crypto.randomUUID(),
      session: binding.p_session,
      accountId: binding.p_account_id,
      generation: binding.p_generation,
    };
    let activeTimelock = false;
    let submissions = 0;
    let documentMatches = false;
    const run = () =>
      runWahaReceiptWorker(
        config,
        async (name, args, signal) => ({
          data: await rpc(name, args, token, signal),
          error: null,
        }),
        (receipt, maxBytes) =>
          readBoundedReceipt(receipt, maxBytes, proxy.address, token, fetch),
        async (url, request) => {
          const endpoint = new URL(url);
          if (
            endpoint.origin !== config.origin ||
            new Headers(request?.headers).get("X-Api-Key") !== config.apiKey
          ) {
            throw Error("Invalid fixture transport configuration");
          }
          switch (endpoint.pathname) {
            case "/api/sessions/fixture":
              return Response.json({
                name: config.session,
                status: "WORKING",
                engine: { engine: "GOWS" },
                me: { id: config.accountId },
              });
            case "/api/sessions/fixture/timelock":
              return Response.json({ isActive: activeTimelock });
            case "/api/sessions/fixture/capping":
              return Response.json({ cappingStatus: "NONE" });
            case "/api/sendFile": {
              if (
                request?.method !== "POST" || typeof request.body !== "string"
              ) throw Error("Expected a document submission");
              const payload = JSON.parse(request.body);
              documentMatches = payload.chatId === "263700000000@c.us" &&
                payload.session === binding.p_session &&
                payload.file?.mimetype === "application/pdf" &&
                payload.file?.data === btoa(new TextDecoder().decode(bytes)) &&
                !payload.file?.url;
              submissions++;
              return Response.json({ id: providerId });
            }
            default:
              throw Error("Unexpected fixture transport path");
          }
        },
      );
    equal(
      "verified customer selected the WAHA receipt",
      await rpc("request_waha_receipt", { p_outbox_id: claim.id }, customer),
      true,
    );
    equal(
      "receipt worker committed provider submission",
      await run(),
      "submitted",
    );
    equal(
      "synthetic provider received exact PDF and confirmed recipient",
      documentMatches,
      true,
    );
    equal(
      "already submitted receipt is not attempted again",
      await run(),
      "empty",
    );
    equal("exactly one provider submission", submissions, 1);
    equal(
      "owner sees submitted before acknowledgement",
      (await rpc("get_my_waha_receipt", { p_invoice_id: invoice }, customer))
        ?.state,
      "submitted",
    );
    const acknowledgement = JSON.stringify({
      ...JSON.parse(body),
      id: "fixture-ack-event",
      event: "message.ack",
      payload: {
        id: providerId,
        from: "263700000000@c.us",
        fromMe: true,
        ack: 3,
        ackName: "READ",
      },
    });
    equal(
      "signed provider acknowledgement accepted",
      (await send(webhookKey, acknowledgement)).status,
      204,
    );
    equal(
      "owner sees correlated read state",
      (await rpc("get_my_waha_receipt", { p_invoice_id: invoice }, customer))
        ?.state,
      "read",
    );

    const restricted = "00000000-0000-4000-8000-000000000033";
    const queued = "00000000-0000-4000-8000-000000000034";
    equal(
      "customer admits request before restriction",
      await rpc("request_waha_receipt", { p_outbox_id: restricted }, customer),
      true,
    );
    equal(
      "another receipt queues before restriction",
      await rpc("request_waha_receipt", { p_outbox_id: queued }, customer),
      true,
    );
    activeTimelock = true;
    equal(
      "active timelock stops the receipt before admission",
      await run(),
      "hold",
    );
    activeTimelock = false;
    equal(
      "account hold persists across worker invocations and stops queued receipt",
      await run(),
      "empty",
    );
    equal(
      "restriction produced no additional provider submissions",
      submissions,
      1,
    );
    const health = await rpc("get_gtr_waha_staff_queue_health", {}, staff);
    equal(
      "transport metrics show the active account hold",
      health[0]?.held_accounts,
      1,
    );
  }
} finally {
  Deno.serve = serve;
  await Promise.all(servers.map(({ server }) => server.shutdown()));
}
