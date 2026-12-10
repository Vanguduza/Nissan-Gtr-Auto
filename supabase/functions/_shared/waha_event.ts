/** Authenticated event normalisation; caller must persist and deduplicate before side effects. */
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
  };
const MAX_BODY = 64 * 1024;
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
export async function verifyWahaEvent(
  raw: Uint8Array,
  headers: Headers,
  cfg: { key: string; session: string },
  now = Date.now(),
): Promise<WahaEvent | null> {
  if (
    raw.length > MAX_BODY || cfg.key.length < 32 ||
    !/^[a-zA-Z0-9_-]{1,64}$/.test(cfg.session) ||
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
    const p = object(event.payload);
    if (!p) return null;
    const prefix = cfg.session + ":";
    if (event.event === "session.status") {
      // Connectivity or ambiguous status may only set a hold, never clear one.
      const data = object(p.data);
      const lock = object(data?.reachoutTimelock);
      const cap = object(data?.messageCapping);
      if (
        p.status !== "WORKING" || lock?.isActive !== false ||
        cap?.cappingStatus !== "NONE"
      ) return { kind: "hold", key: prefix + event.id };
      return null;
    }
    if (!validId(p.id)) return null;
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
      typeof p.from === "string" && /^\d+@(c\.us|lid)$/.test(p.from) &&
      p.hasMedia === false && typeof p.body === "string" && p.body.trim() &&
      p.body.length <= 4096
    ) {
      return {
        kind: "inbound",
        key: prefix + p.id,
        messageId: p.id,
        sender: p.from,
        text: p.body,
      };
    }
    return null;
  } catch {
    return null;
  }
}
