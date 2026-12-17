/** Authenticated event normalisation; caller must persist and deduplicate before side effects. */
import {
  matchesWahaAccount,
  validWahaIdentity,
  type WahaIdentity,
} from "./waha_identity.ts";
export type WahaWebhookConfig = Readonly<{ key: string } & WahaIdentity>;
export type WahaAttachment = "image" | "voice" | "pdf" | "unsupported";
const attachmentMessages: Record<WahaAttachment, string> = {
  image: "Customer sent an image.",
  voice: "Customer sent an audio message.",
  pdf: "Customer sent a PDF.",
  unsupported: "Customer sent an attachment.",
};

export function isWahaAttachment(value: unknown): value is WahaAttachment {
  return typeof value === "string" && Object.hasOwn(attachmentMessages, value);
}

function describeAttachment(value: unknown): WahaAttachment {
  const mime = object(value)?.mimetype;
  if (typeof mime !== "string" || mime.length > 96) return "unsupported";
  const contentType = mime.toLowerCase().split(";", 1)[0].trim();
  if (
    ["image/jpeg", "image/png", "image/webp", "image/gif"].includes(contentType)
  ) return "image";
  if (
    ["audio/ogg", "audio/opus", "audio/mpeg", "audio/mp4", "audio/aac"]
      .includes(contentType)
  ) return "voice";
  return contentType === "application/pdf" ? "pdf" : "unsupported";
}

export type WahaAck = "provider_accepted" | "delivered" | "read";
export type WahaEvent =
  | { kind: "ack"; key: string; messageId: string; stage: WahaAck }
  | { kind: "hold"; key: string }
  | {
    kind: "inbound";
    key: string;
    sender: string;
    messageId: string;
    text: string;
    sentAt?: number;
    attachment?: WahaAttachment;
  };
export const MAX_WAHA_EVENT_BODY = 64 * 1024;
const validId = (v: unknown): v is string =>
  typeof v === "string" && /^[a-zA-Z0-9_@.:-]{1,512}$/.test(v);
const object = (v: unknown): Record<string, unknown> | null =>
  v !== null && typeof v === "object" && !Array.isArray(v)
    ? v as Record<string, unknown>
    : null;
export function advanceWahaAck(
  current: WahaAck | null,
  incoming: WahaAck,
): WahaAck {
  const order: WahaAck[] = ["provider_accepted", "delivered", "read"];
  return current && order.indexOf(current) > order.indexOf(incoming)
    ? current
    : incoming;
}
export async function authenticateWahaEvent(
  raw: Uint8Array,
  headers: Headers,
  cfg: WahaWebhookConfig,
  now = Date.now(),
): Promise<Record<string, unknown> | null> {
  if (
    raw.length > MAX_WAHA_EVENT_BODY || cfg.key.length < 32 ||
    !validWahaIdentity(cfg) ||
    headers.get("X-Webhook-Hmac-Algorithm") !== "sha512"
  ) return null;
  const sig = headers.get("X-Webhook-Hmac") ?? "";
  if (!/^[0-9a-f]{128}$/i.test(sig)) return null;
  try {
    const key = await crypto.subtle.importKey(
      "raw",
      new TextEncoder().encode(cfg.key),
      { name: "HMAC", hash: "SHA-512" },
      false,
      ["verify"],
    );
    const signature = Uint8Array.from(
      sig.match(/../g)!,
      (s) => parseInt(s, 16),
    );
    if (
      !await crypto.subtle.verify("HMAC", key, signature, raw as BufferSource)
    ) return null;
    const event = object(
      JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(raw)),
    );
    // Timestamp is in the signed body; unsigned HTTP timestamp is not trusted.
    if (
      !event || event.session !== cfg.session || event.engine !== "GOWS" ||
      !validId(event.id) || typeof event.timestamp !== "number" ||
      !Number.isSafeInteger(event.timestamp) ||
      event.timestamp < now - 300000 || event.timestamp > now + 30000
    ) return null;
    return event;
  } catch {
    return null;
  }
}

/** Normalise only after authenticating the envelope. */
export function normalizeAuthenticatedWahaEvent(
  event: Record<string, unknown>,
  identity: WahaIdentity,
): WahaEvent | null {
  try {
    const p = object(event.payload);
    if (
      !p || !validWahaIdentity(identity) ||
      event.session !== identity.session || !validId(event.id)
    ) return null;
    const prefix = identity.session + ":";
    const sameAccount = matchesWahaAccount(event.me, identity);
    if (event.event === "session.status") {
      // Connectivity or ambiguous status may only set a hold, never clear one.
      const data = object(p.data);
      const me = object(event.me);
      const locks = [data?.reachoutTimelock, me?.reachoutTimelock].filter((v) =>
        v != null
      ).map(object);
      const caps = [data?.messageCapping, me?.messageCapping].filter((v) =>
        v != null
      ).map(object);
      // Contradictory, unknown or missing evidence never clears a hold.
      if (
        !sameAccount || p.name !== identity.session || p.status !== "WORKING" ||
        !locks.length || !locks.every((lock) => lock?.isActive === false) ||
        !caps.length || !caps.every((cap) => cap?.cappingStatus === "NONE")
      ) return { kind: "hold", key: prefix + event.id };
      return null;
    }
    if (!sameAccount || !validId(p.id)) return null;
    if (
      event.event === "message.ack" && p.fromMe === true &&
      typeof p.from === "string" && /^\d+@(c\.us|lid)$/.test(p.from) &&
      p.participant == null
    ) {
      const mapping: Record<string, [number, WahaAck]> = {
        SERVER: [1, "provider_accepted"],
        DEVICE: [2, "delivered"],
        READ: [3, "read"],
        PLAYED: [4, "read"],
      };
      const match =
        typeof p.ackName === "string" && Object.hasOwn(mapping, p.ackName)
          ? mapping[p.ackName]
          : null;
      if (!match || p.ack !== match[0]) return null;
      return {
        kind: "ack",
        key: prefix + p.id + ":" + match[1],
        messageId: p.id,
        stage: match[1],
      };
    }
    if (
      event.event === "message" && p.fromMe === false &&
      typeof p.from === "string" && /^\d{1,20}@(c\.us|lid)$/.test(p.from) &&
      p.participant == null && typeof p.hasMedia === "boolean"
    ) {
      const attachment = p.hasMedia ? describeAttachment(p.media) : undefined;
      const text = attachment ? attachmentMessages[attachment] : p.body;
      if (typeof text !== "string" || !text.trim() || text.length > 4096) {
        return null;
      }
      // The payload timestamp marks message creation in Unix seconds. The
      // signed envelope timestamp marks webhook dispatch in milliseconds.
      const sentAt = typeof p.timestamp === "number" &&
          Number.isSafeInteger(p.timestamp) && p.timestamp >= 1_000_000_000 &&
          typeof event.timestamp === "number" &&
          p.timestamp <= Math.floor(event.timestamp / 1000) + 30
        ? p.timestamp
        : undefined;
      return {
        kind: "inbound",
        key: prefix + p.id,
        messageId: p.id,
        sender: p.from,
        text,
        ...(attachment ? { attachment } : {}),
        ...(sentAt === undefined ? {} : { sentAt }),
      };
    }
    return null;
  } catch {
    return null;
  }
}

/** Compatibility wrapper for existing callers. */
export async function verifyWahaEvent(
  raw: Uint8Array,
  headers: Headers,
  cfg: WahaWebhookConfig,
  now = Date.now(),
): Promise<WahaEvent | null> {
  const envelope = await authenticateWahaEvent(raw, headers, cfg, now);
  return envelope ? normalizeAuthenticatedWahaEvent(envelope, cfg) : null;
}
