/** WAHA GOWS contract candidate. No production callers or default HTTP client. */
import {
  matchesWahaAccount,
  validWahaIdentity,
  type WahaIdentity,
} from "./waha_identity.ts";
import { withinDeadline } from "./waha_deadline.ts";
export type WahaConfig = Readonly<
  { origin: string; apiKey: string } & WahaIdentity
>;
export type HttpClient = (
  input: string,
  init: RequestInit,
) => Promise<Response>;
export type WahaIntent = Readonly<{
  recipient: string;
  purpose: "transactional_receipt" | "requested_update" | "customer_support";
  consentVerified: boolean;
  content: { kind: "text"; text: string } | {
    kind: "pdf";
    bytes: Uint8Array;
    filename: string;
    caption: string;
  };
}>;
export type WahaResult = { disposition: "submitted"; messageId: string } | {
  disposition: "hold" | "uncertain";
  reason: string;
};
const MAX_PDF = 2 * 1024 * 1024;
const MAX_RESPONSE = 64 * 1024;
const purposes = new Set([
  "transactional_receipt",
  "requested_update",
  "customer_support",
]);
function record(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) {
    throw Error("Invalid response");
  }
  return v as Record<string, unknown>;
}
async function readObject(response: Response, signal: AbortSignal) {
  if (!response.ok || !response.body) {
    void response.body?.cancel().catch(() => {});
    throw Error("Response unavailable");
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, json = "";
  try {
    while (true) {
      const { done, value } = await withinDeadline(reader.read(), signal);
      if (done) break;
      size += value.byteLength;
      if (size > MAX_RESPONSE) throw Error("Response too large");
      json += decoder.decode(value, { stream: true });
    }
    return record(JSON.parse(json + decoder.decode()));
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}
/** Native encoding where available; bounded portable fallback for older Edge runtimes. */
export function encodeWahaMedia(
  bytes: Uint8Array,
  nativeEnabled = true,
): string {
  if (bytes.length > MAX_PDF) throw Error("Media too large");
  const native = (bytes as Uint8Array & { toBase64?: () => string }).toBase64;
  if (nativeEnabled && typeof native === "function") return native.call(bytes);
  let binary = "";
  for (let offset = 0; offset < bytes.length; offset += 8192) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + 8192));
  }
  return btoa(binary);
}
function payload(
  intent: WahaIntent,
  session: string,
): { path: string; body: object } {
  if (!intent.consentVerified || !purposes.has(intent.purpose)) {
    throw Error("Intent not admitted");
  }
  const content = intent.content;
  const phoneRecipient = /^\+[1-9]\d{7,14}$/.test(intent.recipient);
  const directSupportRecipient = intent.purpose === "customer_support" &&
    content.kind === "text" &&
    /^[0-9]{1,20}@(c[.]us|lid)$/.test(intent.recipient);
  if (!phoneRecipient && !directSupportRecipient) {
    throw Error("Invalid recipient");
  }
  const common = {
    session,
    chatId: phoneRecipient
      ? intent.recipient.slice(1) + "@c.us"
      : intent.recipient,
  };
  if (content.kind === "text") {
    if (!content.text.trim() || content.text.length > 4096) {
      throw Error("Invalid text");
    }
    // Avoid unnecessary preview fetching and disclosure of private receipt links.
    return {
      path: "/api/sendText",
      body: {
        ...common,
        text: content.text,
        linkPreview: false,
        linkPreviewHighQuality: false,
      },
    };
  }
  if (
    content.kind !== "pdf" || !content.bytes.length ||
    content.bytes.length > MAX_PDF ||
    !/^[a-zA-Z0-9_-]{1,80}\.pdf$/.test(content.filename) ||
    content.caption.length > 1024 ||
    new TextDecoder().decode(content.bytes.subarray(0, 5)) !== "%PDF-"
  ) throw Error("Invalid document");
  // No external media URL; avoid an intermediate binary string where supported.
  return {
    path: "/api/sendFile",
    body: {
      ...common,
      caption: content.caption,
      file: {
        filename: content.filename,
        mimetype: "application/pdf",
        data: encodeWahaMedia(content.bytes),
      },
    },
  };
}
/** Caller must own the durable outbox and exclusive send admission. No automatic retry or provider switch. */
export async function submitWahaCandidate(
  cfg: WahaConfig,
  intent: WahaIntent,
  http: HttpClient,
  admit: () => Promise<boolean>,
  timeoutMs = 15000,
): Promise<WahaResult> {
  let attempted = false;
  try {
    const url = new URL(cfg.origin);
    if (
      url.protocol !== "https:" || url.username || url.password ||
      url.pathname !== "/" || url.search || url.hash || !cfg.apiKey.trim() ||
      !validWahaIdentity(cfg)
    ) throw Error("Invalid transport config");
    const request = payload(intent, cfg.session);
    const headers = {
      "X-Api-Key": cfg.apiKey,
      "Content-Type": "application/json",
    };
    if (
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000
    ) throw Error("Invalid transport timeout");
    const signal = AbortSignal.timeout(timeoutMs);
    const exchange = async (path: string, init: RequestInit) => {
      if (signal.aborted) throw Error("Operation deadline exceeded");
      const pending = http(url.origin + path, { ...init, signal });
      // If an injected client ignores cancellation, discard any late response.
      void pending.then((response) => {
        if (signal.aborted) void response.body?.cancel().catch(() => {});
      }, () => {});
      return readObject(await withinDeadline(pending, signal), signal);
    };
    const get = (path: string) =>
      exchange(path, { headers, method: "GET", redirect: "error" });
    const sessionPath = "/api/sessions/" + cfg.session;
    const state = await get(sessionPath);
    if (
      state.name !== cfg.session || state.status !== "WORKING" ||
      record(state.engine).engine !== "GOWS"
    ) return { disposition: "hold", reason: "SESSION_NOT_READY" };
    if (!matchesWahaAccount(state.me, cfg)) {
      return { disposition: "hold", reason: "ACCOUNT_IDENTITY_NOT_CONFIRMED" };
    }
    const restriction = await get(sessionPath + "/timelock");
    if (restriction.isActive === true) {
      return { disposition: "hold", reason: "ACCOUNT_TIMELOCK_ACTIVE" };
    }
    if (restriction.isActive !== false) {
      return { disposition: "hold", reason: "RESTRICTION_OR_UNKNOWN" };
    }
    const capping = await get(sessionPath + "/capping");
    if (capping.cappingStatus === "CAPPED") {
      return { disposition: "hold", reason: "ACCOUNT_MESSAGE_CAP_REACHED" };
    }
    if (capping.cappingStatus !== "NONE") {
      return { disposition: "hold", reason: "CAP_OR_UNKNOWN" };
    }
    if (signal.aborted) {
      return { disposition: "hold", reason: "PREFLIGHT_EXPIRED" };
    }
    // Consume the durable one-use admission after health checks, not before them.
    if (await withinDeadline(admit(), signal) !== true) {
      return { disposition: "hold", reason: "ADMISSION_NOT_CONFIRMED" };
    }
    if (signal.aborted) {
      return { disposition: "hold", reason: "PREFLIGHT_EXPIRED" };
    }
    attempted = true;
    const response = await exchange(request.path, {
      headers,
      method: "POST",
      redirect: "error",
      body: JSON.stringify(request.body),
    });
    const id = response.id;
    if (typeof id !== "string" || !id.trim() || id.length > 512) {
      throw Error("Missing message id");
    }
    return { disposition: "submitted", messageId: id };
  } catch {
    // No exception bodies, signed URLs, recipient identifiers or credentials escape.
    return attempted
      ? { disposition: "uncertain", reason: "SUBMISSION_NOT_CONFIRMED" }
      : { disposition: "hold", reason: "PREFLIGHT_NOT_CONFIRMED" };
  }
}
