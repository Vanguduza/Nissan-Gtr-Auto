import { validWahaIdentity, type WahaIdentity } from "./waha_identity.ts";
import type { WahaEvent } from "./waha_event.ts";
import type { WahaEventSink } from "./waha_ingress.ts";

export type WahaInboxBinding = Readonly<WahaIdentity & { generation: number }>;
export type InboxRpc = (
  args: {
    p_session: string;
    p_account_id: string;
    p_generation: number;
    p_event: WahaEvent;
  },
  signal: AbortSignal,
) => PromiseLike<{ data: unknown; error: unknown }>;

/** Durable acknowledgement only for committed, exact-identity event writes. */
export function createWahaInboxSink(
  binding: WahaInboxBinding,
  rpc: InboxRpc,
): WahaEventSink {
  if (
    !validWahaIdentity(binding) || !Number.isSafeInteger(binding.generation) ||
    binding.generation < 1
  ) throw Error("Invalid inbox binding");
  const bound = Object.freeze({ ...binding });
  return async (event, signal) => {
    if (signal.aborted) throw Error("Inbox deadline exceeded");
    const { data, error } = await rpc({
      p_session: bound.session,
      p_account_id: bound.accountId,
      p_generation: bound.generation,
      p_event: event,
    }, signal);
    if (error || !(data === "stored" || data === "duplicate")) {
      throw Error("Inbox persistence not confirmed");
    }
    return data;
  };
}
