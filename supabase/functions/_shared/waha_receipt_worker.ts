import { validWahaIdentity } from "./waha_identity.ts";
import type { WahaInboxBinding } from "./waha_inbox_sink.ts";
import {
  type ReceiptAttemptPorts,
  type ReceiptClaim,
  runWahaReceiptAttempt,
} from "./waha_receipt_attempt.ts";
import {
  type HttpClient,
  submitWahaCandidate,
  type WahaConfig,
} from "./waha_transport.ts";
import { withinDeadline } from "./waha_deadline.ts";
import { brandWhatsAppText } from "./message_branding.ts";

export type WahaReceiptConfig = WahaConfig & WahaInboxBinding;
export type ReceiptRpc = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => PromiseLike<{ data: unknown; error: unknown }>;
export function readWahaReceiptConfig(
  env: (key: string) => string | undefined,
): WahaReceiptConfig | null {
  if (env("WAHA_RECEIPTS_ENABLED") !== "true") return null;
  const config = {
    origin: env("WAHA_ORIGIN") ?? "",
    apiKey: env("WAHA_API_KEY") ?? "",
    session: env("WAHA_SESSION") ?? "",
    accountId: env("WAHA_ACCOUNT_ID") ?? "",
    generation: Number(env("WAHA_ACCOUNT_GENERATION")),
  };
  if (
    !validWahaIdentity(config) || !Number.isSafeInteger(config.generation) ||
    config.generation < 1 || !config.apiKey.trim()
  ) throw Error("WAHA receipt configuration invalid");
  const url = new URL(config.origin);
  if (
    url.protocol !== "https:" || url.username || url.password ||
    url.pathname !== "/" || url.search || url.hash
  ) throw Error("WAHA receipt configuration invalid");
  return Object.freeze(config);
}

/** Fixed-origin private receipt fetch. Never accepts provider URLs or redirects. */
export async function readBoundedReceipt(
  claim: ReceiptClaim,
  maxBytes: number,
  storageOrigin: string,
  serviceKey: string,
  http: HttpClient,
): Promise<Uint8Array> {
  if (
    !Number.isSafeInteger(claim.byteSize) || claim.byteSize < 5 ||
    claim.byteSize > maxBytes || maxBytes > 2097152 ||
    !(/^[0-9a-f-]{36}\/[a-f0-9]{64}\.pdf$/.test(claim.storagePath)) ||
    !claim.storagePath.endsWith("/" + claim.artifactSha256 + ".pdf")
  ) throw Error("Invalid receipt storage binding");
  const base = new URL(storageOrigin);
  // The configured Supabase service origin can be the internal HTTP gateway.
  if (
    !["http:", "https:"].includes(base.protocol) || base.username ||
    base.password || base.pathname !== "/" || base.search || base.hash ||
    !serviceKey
  ) throw Error("Invalid storage origin");
  const signal = AbortSignal.timeout(10000);
  const pending = http(
    base.origin + "/storage/v1/object/authenticated/customer-receipts/" +
      claim.storagePath,
    {
      method: "GET",
      redirect: "error",
      headers: { Authorization: "Bearer " + serviceKey, apikey: serviceKey },
      signal,
    },
  );
  void pending.then((response) => {
    if (signal.aborted) void response.body?.cancel().catch(() => {});
  }, () => {});
  const response = await withinDeadline(pending, signal);
  const declared = response.headers.get("content-length");
  if (
    !response.ok || !response.body ||
    (declared !== null &&
      (!/^\d+$/.test(declared) || Number(declared) !== claim.byteSize))
  ) {
    void response.body?.cancel().catch(() => {});
    throw Error("Receipt storage unavailable");
  }
  const reader = response.body.getReader();
  const bytes = new Uint8Array(claim.byteSize);
  let offset = 0;
  try {
    while (true) {
      const { done, value } = await withinDeadline(reader.read(), signal);
      if (done) break;
      if (value.length > bytes.length - offset) {
        throw Error("Receipt size exceeded");
      }
      bytes.set(value, offset);
      offset += value.length;
    }
    if (offset !== bytes.length) throw Error("Receipt size mismatch");
    return bytes;
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
}

/** One bounded, durable receipt attempt. No provider substitution or automatic resend. */
export async function runWahaReceiptWorker(
  cfg: WahaReceiptConfig,
  rpc: ReceiptRpc,
  load: ReceiptAttemptPorts["load"],
  http: HttpClient,
): Promise<"empty" | "submitted" | "hold" | "uncertain"> {
  const binding = {
    session: cfg.session,
    accountId: cfg.accountId,
    generation: cfg.generation,
  };
  const args = {
    p_session: binding.session,
    p_account_id: binding.accountId,
    p_generation: binding.generation,
  };
  async function call(
    name: string,
    params: Record<string, unknown>,
  ): Promise<unknown> {
    const signal = AbortSignal.timeout(5000);
    const { data, error } = await withinDeadline(
      Promise.resolve(rpc(name, params, signal)),
      signal,
    );
    if (error) throw Error("Receipt database operation not confirmed");
    return data;
  }
  const result = await runWahaReceiptAttempt(binding, {
    claim: async () => {
      const data = await call("claim_waha_receipt", args);
      if (data === null) return null;
      if (!data || typeof data !== "object" || Array.isArray(data)) {
        throw Error("Invalid claim receipt");
      }
      return data as ReceiptClaim;
    },
    load,
    admit: async (claim) => {
      const data = await call("admit_waha_receipt", {
        ...args,
        p_id: claim.id,
        p_attempt: claim.attempt,
      });
      if (typeof data !== "boolean") throw Error("Admission outcome unknown");
      return data;
    },
    submit: async (_claim, intent, admit) => {
      const brandedIntent = intent.content.kind === "pdf"
        ? {
          ...intent,
          content: {
            ...intent.content,
            caption: brandWhatsAppText(intent.content.caption, 1024),
          },
        }
        : intent;
      const result = await submitWahaCandidate(cfg, brandedIntent, http, admit);
      if (result.disposition !== "hold") return result;
      const restriction = result.reason === "ACCOUNT_TIMELOCK_ACTIVE"
        ? "timelock"
        : result.reason === "ACCOUNT_MESSAGE_CAP_REACHED"
        ? "message-cap"
        : null;
      if (restriction) {
        const persisted = await call("ingest_gtr_waha_event", {
          ...args,
          p_event: {
            kind: "hold",
            key: binding.session + ":preflight-" + restriction,
          },
        });
        if (persisted !== "stored" && persisted !== "duplicate") {
          throw Error("Account hold was not confirmed");
        }
      }
      return result;
    },
    finish: async (claim, outcome) =>
      await call("finish_waha_receipt", {
        ...args,
        p_id: claim.id,
        p_attempt: claim.attempt,
        p_disposition: outcome.disposition,
        p_provider_message_id: outcome.disposition === "submitted"
          ? outcome.messageId
          : null,
      }) === true,
  });
  return result === "empty" ? "empty" : result.disposition;
}
