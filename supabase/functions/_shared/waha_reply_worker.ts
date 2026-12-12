import {
  type HttpClient,
  submitWahaCandidate,
  type WahaConfig,
} from "./waha_transport.ts";

export type ReplyRpc = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => PromiseLike<{ data: unknown; error: unknown }>;

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : {};
}

export async function runWahaReplyWorker(
  config: WahaConfig,
  generation: number,
  rpc: ReplyRpc,
  http: HttpClient,
): Promise<"empty" | "hold" | "submitted" | "uncertain"> {
  const binding = {
    p_session: config.session,
    p_account_id: config.accountId,
    p_generation: generation,
  };
  const call = async (name: string, args: Record<string, unknown>) => {
    const result = await rpc(name, args, AbortSignal.timeout(5000));
    if (result.error) throw Error("Reply database operation failed");
    return result.data;
  };
  const candidate = await call("next_gtr_waha_support_reply", binding);
  if (candidate === null) return "empty";
  const { id, recipient, text } = record(candidate);
  if (
    typeof id !== "string" || typeof recipient !== "string" ||
    typeof text !== "string"
  ) throw Error("Invalid reply intent");
  let token: string | undefined;

  const result = await submitWahaCandidate(
    config,
    {
      purpose: "customer_support",
      recipient,
      consentVerified: true,
      content: { kind: "text", text },
    },
    http,
    async () => {
      const admission = record(
        await call("admit_gtr_waha_support_reply", {
          ...binding,
          p_intent_id: id,
        }),
      );
      if (typeof admission.token !== "string") return false;
      token = admission.token;
      return admission.recipient === recipient && admission.text === text;
    },
  );

  if (result.disposition === "hold") {
    const restriction = result.reason === "ACCOUNT_TIMELOCK_ACTIVE"
      ? "timelock"
      : result.reason === "ACCOUNT_MESSAGE_CAP_REACHED"
      ? "message-cap"
      : null;
    if (restriction) {
      const stored = await call("ingest_gtr_waha_event", {
        ...binding,
        p_event: {
          kind: "hold",
          key: config.session + ":preflight-" + restriction,
        },
      });
      if (stored !== "stored" && stored !== "duplicate") {
        throw Error("Account hold was not confirmed");
      }
    }
  }

  if (!token) return "hold";
  const completion = { p_intent_id: id, p_token: token };
  if (result.disposition === "submitted") {
    const recorded = await call("finish_gtr_waha_support_reply", {
      ...completion,
      p_provider_message_id: result.messageId,
    });
    if (recorded === true) return "submitted";
  }
  if (await call("finish_gtr_waha_support_reply", completion) !== true) {
    throw Error("Reply completion was not confirmed");
  }
  return "uncertain";
}
