import {
  runWahaSupportWorker,
  type SupportRpc,
} from "./waha_support_worker.ts";
const binding = { session: "fixture", accountId: "111@c.us", generation: 1 };
const event = {
  kind: "inbound",
  key: "fixture:event",
  messageId: "event",
  sender: "123@lid",
  text: "help",
  ownershipVersion: 3,
};
function equal(a: unknown, b: unknown) {
  if (JSON.stringify(a) !== JSON.stringify(b)) throw Error("Unexpected result");
}
Deno.test("worker stores one review draft on its exact source binding", async () => {
  const calls: string[] = [];
  const rpc: SupportRpc = async (name, args) => {
    calls.push(name);
    equal(args.p_session, "fixture");
    equal(args.p_account_id, "111@c.us");
    equal(args.p_generation, 1);
    if (name === "next_gtr_waha_support_event") {
      return { data: event, error: null };
    }
    equal(args.p_event_key, event.key);
    equal(args.p_kind, "help");
    equal(args.p_ownership_version, 3);
    equal(args.p_product_ids, []);
    if (
      typeof args.p_text !== "string" || !args.p_text.includes("oil filter")
    ) {
      throw Error("Missing draft");
    }
    return { data: "stored", error: null };
  };
  equal(await runWahaSupportWorker(binding, rpc, async () => []), "stored");
  equal(calls, ["next_gtr_waha_support_event", "store_gtr_waha_support_draft"]);
});
Deno.test("empty inbox performs no draft writes", async () => {
  let calls = 0;
  equal(
    await runWahaSupportWorker(binding, async () => {
      calls++;
      return { data: null, error: null };
    }, async () => []),
    "empty",
  );
  equal(calls, 1);
});
Deno.test("mismatched event key and non-inbound events rejected before draft write", async () => {
  for (
    const value of [{ ...event, key: "other:event" }, {
      ...event,
      ownershipVersion: 0,
    }, {
      kind: "hold",
      key: "fixture:event",
    }]
  ) {
    let calls = 0;
    let rejected = false;
    try {
      await runWahaSupportWorker(binding, async () => {
        calls++;
        return { data: value, error: null };
      }, async () => []);
    } catch {
      rejected = true;
    }
    equal(rejected, true);
    equal(calls, 1);
  }
});
Deno.test("duplicate draft accepted, inactive or conflicting write held", async () => {
  for (
    const disposition of ["duplicate", "inactive", "conflict", "stale_evidence"]
  ) {
    equal(
      await runWahaSupportWorker(
        binding,
        async (name) => ({
          data: name === "next_gtr_waha_support_event" ? event : disposition,
          error: null,
        }),
        async () => [],
      ),
      disposition === "duplicate" ? "duplicate" : "held",
    );
  }
});

Deno.test("catalogue follow-up fails closed for ambiguous context or unavailable products", async () => {
  const id = "00000000-0000-4000-8000-000000000051";
  const otherProduct = "00000000-0000-4000-8000-000000000052";
  const cases = [
    { context: null, rows: [], lookedUp: false },
    {
      context: id,
      rows: [{ stock_item_id: id, qty_saleable: 0 }],
      lookedUp: true,
    },
    {
      context: id,
      rows: [{ stock_item_id: otherProduct, qty_saleable: 1 }],
      lookedUp: true,
    },
  ];
  for (const { context, rows, lookedUp } of cases) {
    let queried = false;
    const rpc: SupportRpc = async (name, args) => {
      if (name === "next_gtr_waha_support_event") {
        return {
          data: { ...event, text: "Please resend the part link." },
          error: null,
        };
      }
      equal(args.p_event_key, event.key);
      equal(args.p_ownership_version, event.ownershipVersion);
      if (name === "find_gtr_waha_catalogue_follow_up") {
        return { data: context, error: null };
      }
      equal(name, "store_gtr_waha_support_draft");
      equal(args.p_kind, "handoff");
      equal(args.p_product_ids, []);
      return { data: "stored", error: null };
    };
    const draft = await runWahaSupportWorker(binding, rpc, () => {
      throw Error("Follow-up must not fall back to fuzzy product search");
    }, async (productId) => {
      equal(productId, id);
      queried = true;
      return rows;
    });
    equal(draft, "stored");
    equal(queried, lookedUp);
  }
});
