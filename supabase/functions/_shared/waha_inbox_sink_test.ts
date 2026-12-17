import { createWahaInboxSink } from "./waha_inbox_sink.ts";
import type { WahaEvent } from "./waha_event.ts";
const binding = { session: "fixture", accountId: "111@c.us", generation: 1 };
const event: WahaEvent = { kind: "hold", key: "fixture:evt_test" };
Deno.test("sink binds generation and only acknowledges stored or duplicate", async () => {
  const signal = new AbortController().signal;
  for (const data of ["stored", "duplicate"] as const) {
    const sink = createWahaInboxSink(binding, async (args, actualSignal) => {
      if (
        actualSignal !== signal || args.p_session !== binding.session ||
        args.p_account_id !== binding.accountId || args.p_generation !== 1 ||
        args.p_event !== event
      ) throw Error("Wrong RPC contract");
      return { data, error: null };
    });
    if (await sink(event, signal) !== data) {
      throw Error("Wrong persistence receipt");
    }
  }
});
Deno.test("conflict, inactive, malformed or failed persistence never acknowledged", async () => {
  for (
    const outcome of [
      { data: "conflict", error: null },
      { data: "inactive", error: null },
      { data: null, error: null },
      { data: "stored", error: { message: "synthetic internal error" } },
    ]
  ) {
    const sink = createWahaInboxSink(binding, async () => outcome);
    let rejected = false;
    try {
      await sink(event, new AbortController().signal);
    } catch (error) {
      rejected = String(error) === "Error: Inbox persistence not confirmed";
    }
    if (!rejected) throw Error("Unexpected acknowledgement");
  }
});
Deno.test("expired signal never invokes RPC", async () => {
  const controller = new AbortController();
  controller.abort();
  let calls = 0;
  const sink = createWahaInboxSink(binding, async () => {
    calls++;
    return { data: "stored", error: null };
  });
  let rejected = false;
  try {
    await sink(event, controller.signal);
  } catch {
    rejected = true;
  }
  if (!rejected || calls !== 0) {
    throw Error("Expired operation reached storage");
  }
});
