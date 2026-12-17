import { validWahaIdentity } from "./waha_identity.ts";
import type { WahaInboxBinding } from "./waha_inbox_sink.ts";
import {
  prepareWahaSupportDraft,
  type PublicProductSearch,
} from "./waha_support_draft.ts";
import { withinDeadline } from "./waha_deadline.ts";
import { isWahaAttachment, type WahaEvent } from "./waha_event.ts";
export type SupportRpc = (
  name: string,
  args: Record<string, unknown>,
  signal: AbortSignal,
) => PromiseLike<{ data: unknown; error: unknown }>;
/** One review-only draft per invocation. No outbound message operation. */
export async function runWahaSupportWorker(
  binding: WahaInboxBinding,
  rpc: SupportRpc,
  search: PublicProductSearch,
  lookupById?: (productId: string, signal: AbortSignal) => Promise<unknown>,
): Promise<"empty" | "stored" | "duplicate" | "held"> {
  if (
    !validWahaIdentity(binding) || !Number.isSafeInteger(binding.generation) ||
    binding.generation < 1
  ) throw Error("Invalid support binding");
  const args = {
    p_session: binding.session,
    p_account_id: binding.accountId,
    p_generation: binding.generation,
  };
  async function call(
    name: string,
    params: Record<string, unknown>,
    signal = AbortSignal.timeout(5000),
  ) {
    const { data, error } = await withinDeadline(
      Promise.resolve(rpc(name, params, signal)),
      signal,
    );
    if (error) throw Error("Support database operation not confirmed");
    return data;
  }
  const value = await call("next_gtr_waha_support_event", args);
  if (value === null) return "empty";
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw Error("Invalid support event");
  }
  const x = value as Record<string, unknown>;
  const version = x.ownershipVersion;
  const attachment = x.attachment;
  if (
    typeof version !== "number" || !Number.isSafeInteger(version) ||
    version < 1 || x.kind !== "inbound" || typeof x.messageId !== "string" ||
    !/^[a-zA-Z0-9_@.:-]{1,512}$/.test(x.messageId) ||
    x.key !== binding.session + ":" + x.messageId ||
    typeof x.sender !== "string" || !/^\d{1,20}@(c\.us|lid)$/.test(x.sender) ||
    typeof x.text !== "string" || !x.text.trim() || x.text.length > 4096 ||
    (attachment !== undefined && !isWahaAttachment(attachment))
  ) throw Error("Invalid support event");
  const event = Object.freeze({
    kind: "inbound",
    key: x.key,
    sender: x.sender,
    messageId: x.messageId,
    text: x.text,
    ...(attachment ? { attachment } : {}),
  }) as WahaEvent;
  const draft = await prepareWahaSupportDraft(
    event,
    search,
    lookupById
      ? async (signal) => {
        const id = await call("find_gtr_waha_catalogue_follow_up", {
          ...args,
          p_event_key: event.key,
          p_ownership_version: version,
        }, signal);
        signal.throwIfAborted();
        if (id === null) return [];
        if (
          typeof id !== "string" ||
          !/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/
            .test(id)
        ) throw Error("Invalid catalogue context");
        const rows = await lookupById(id, signal);
        if (!Array.isArray(rows)) throw Error("Invalid catalogue context");
        return rows.filter((row) =>
          row?.stock_item_id === id && Number(row.qty_saleable) > 0
        );
      }
      : undefined,
  );
  if (!draft || draft.sourceKey !== event.key || draft.text.length > 2048) {
    throw Error("Invalid support draft");
  }
  const result = await call("store_gtr_waha_support_draft", {
    ...args,
    p_event_key: draft.sourceKey,
    p_kind: draft.kind,
    p_text: draft.text,
    p_ownership_version: version,
    p_product_ids: draft.productIds,
    ...(draft.catalogueOutcome
      ? { p_catalogue_outcome: draft.catalogueOutcome }
      : {}),
  });
  if (result === "stored" || result === "duplicate") return result;
  if (
    result === "inactive" || result === "conflict" ||
    result === "stale_evidence"
  ) return "held";
  throw Error("Support draft persistence not confirmed");
}
