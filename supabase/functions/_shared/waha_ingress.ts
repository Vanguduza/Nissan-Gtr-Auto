import { withinDeadline } from "./waha_deadline.ts";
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
  signal: AbortSignal,
) => Promise<"stored" | "duplicate">;

async function boundedBody(
  request: Request,
  signal: AbortSignal,
): Promise<Uint8Array | null> {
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
      const { done, value } = await withinDeadline(reader.read(), signal);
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
  timeoutMs = 5000,
): Promise<Response> {
  const reply = (status: number) =>
    new Response(null, { status, headers: { "Cache-Control": "no-store" } });
  if (request.method !== "POST") return reply(405);
  if (
    !/^application\/json(?:\s*;|$)/i.test(
      request.headers.get("content-type") ?? "",
    )
  ) return reply(415);
  const deadline = AbortSignal.timeout(timeoutMs);
  let raw: Uint8Array | null;
  try {
    raw = await boundedBody(request, deadline);
  } catch {
    return reply(deadline.aborted ? 408 : 400);
  }
  if (raw === null) return reply(413);
  const envelope = await authenticateWahaEvent(raw, request.headers, cfg, now);
  if (!envelope) return reply(401);
  const event = normalizeAuthenticatedWahaEvent(envelope, cfg);
  if (!event) return reply(204);
  try {
    if (deadline.aborted) return reply(503);
    const result = await withinDeadline(persist(event, deadline), deadline);
    return reply(result === "stored" || result === "duplicate" ? 204 : 503);
  } catch {
    return reply(503);
  }
}

// One long-lived handler per account. A timed-out storage operation retains its
// capacity slot until it actually settles, so stuck sinks cannot accumulate.
export function createWahaWebhookHandler(
  cfg: WahaWebhookConfig,
  persist: WahaEventSink,
  maxConcurrent = 8,
  timeoutMs = 5000,
): (request: Request) => Promise<Response> {
  if (
    !Number.isSafeInteger(maxConcurrent) || maxConcurrent < 1 ||
    maxConcurrent > 32 ||
    !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 30000
  ) throw Error("Invalid intake limits");
  let active = 0;
  return async (request) => {
    if (active >= maxConcurrent) {
      return new Response(null, {
        status: 503,
        headers: { "Cache-Control": "no-store" },
      });
    }
    active++;
    let writing = false;
    let returned = false;
    try {
      return await acceptWahaWebhook(
        request,
        cfg,
        async (event, signal) => {
          writing = true;
          try {
            return await persist(event, signal);
          } finally {
            writing = false;
            if (returned) active--;
          }
        },
        Date.now(),
        timeoutMs,
      );
    } finally {
      returned = true;
      if (!writing) active--;
    }
  };
}
