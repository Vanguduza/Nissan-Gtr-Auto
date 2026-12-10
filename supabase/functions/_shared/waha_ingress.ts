import {
  authenticateWahaEvent,
  MAX_WAHA_EVENT_BODY,
  normalizeAuthenticatedWahaEvent,
  type WahaEvent,
  type WahaWebhookConfig,
} from "./waha_event.ts";

/** A production sink must atomically persist event and deduplication key before acknowledging. */
export type WahaEventSink = (
  event: WahaEvent,
) => Promise<"stored" | "duplicate">;

async function boundedBody(request: Request): Promise<Uint8Array | null> {
  const declared = request.headers.get("content-length");
  if (
    declared !== null &&
    (!/^\d+$/.test(declared) || Number(declared) > MAX_WAHA_EVENT_BODY)
  ) return null;
  if (!request.body) return null;
  const reader = request.body.getReader();
  const buffer = new Uint8Array(MAX_WAHA_EVENT_BODY);
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (value.length > buffer.length - size) return null;
      buffer.set(value, size);
      size += value.length;
    }
    return buffer.subarray(0, size);
  } finally {
    // Do not wait for cancellation of a remote stream before returning an error.
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** Transport-neutral intake. No outbound send, network, or database dependency. */
export async function acceptWahaWebhook(
  request: Request,
  cfg: WahaWebhookConfig,
  persist: WahaEventSink,
  now = Date.now(),
): Promise<Response> {
  const reply = (status: number) =>
    new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return reply(405);
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) return reply(415);
  let raw: Uint8Array | null;
  try {
    raw = await boundedBody(request);
  } catch {
    return reply(400);
  }
  if (raw === null) return reply(413);
  const envelope = await authenticateWahaEvent(raw, request.headers, cfg, now);
  if (!envelope) return reply(401);
  const event = normalizeAuthenticatedWahaEvent(envelope, cfg);
  if (!event) return reply(204);
  try {
    const result = await persist(event);
    return reply(result === "stored" || result === "duplicate" ? 204 : 503);
  } catch {
    return reply(503);
  }
}
