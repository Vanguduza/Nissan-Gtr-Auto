import { prepareWahaSupportDraft } from "./waha_support_draft.ts";
import type { WahaEvent } from "./waha_event.ts";
const inbound = (text: string): WahaEvent => ({
  kind: "inbound",
  key: "fixture:synthetic",
  messageId: "synthetic",
  sender: "123@lid",
  text,
});
const noSearch = () => Promise.reject(Error("unexpected lookup"));
function equal(a: unknown, b: unknown) {
  if (a !== b) throw Error("Unexpected fixture result");
}
Deno.test("help and noncatalog requests have no database lookup", async () => {
  let calls = 0;
  const search = () => {
    calls++;
    return Promise.resolve([]);
  };
  equal((await prepareWahaSupportDraft(inbound("help"), search))?.kind, "help");
  equal(
    (await prepareWahaSupportDraft(inbound("Where is my order?"), search))
      ?.kind,
    "handoff",
  );
  equal(
    (await prepareWahaSupportDraft(
      inbound("FIND https://fixture.invalid"),
      search,
    ))?.kind,
    "handoff",
  );
  equal(calls, 0);
});
Deno.test("public product draft uses only public titles and product links", async () => {
  const id = "00000000-0000-4000-8000-000000000101";
  const draft = await prepareWahaSupportDraft(
    inbound("FIND oil filter"),
    async (query, limit) => {
      equal(query, "oil filter");
      equal(limit, 5);
      return [
        {
          stock_item_id: id,
          title: "Nissan oil filter",
          supplier: "private",
          cost: 1,
          oem_part_number: "private",
        },
        { stock_item_id: id, title: "Duplicate" },
        { stock_item_id: "bad", title: "Bad" },
      ];
    },
  );
  equal(draft?.kind, "catalog");
  equal(draft?.sourceKey, "fixture:synthetic");
  equal(draft?.productIds.join(","), id);
  if (
    !draft?.text.includes("https://www.nissangtrauto.co.zw/parts/" + id) ||
    draft.text.includes("private") || draft.text.includes("Duplicate")
  ) throw Error("Invalid draft projection");
});
Deno.test("failed or empty search hands off without exposing exception", async () => {
  for (
    const search of [
      noSearch,
      async () => [],
      async () => ({ data: "unexpected" }),
    ]
  ) {
    const draft = await prepareWahaSupportDraft(
      inbound("FIND oil filter"),
      search,
    );
    equal(draft?.kind, "handoff");
    if (draft?.text.includes("unexpected")) {
      throw Error("Internal error exposed");
    }
  }
});
Deno.test("acknowledgements and account holds never create customer drafts", async () => {
  equal(
    await prepareWahaSupportDraft(
      { kind: "hold", key: "fixture:hold" },
      noSearch,
    ),
    null,
  );
  equal(
    await prepareWahaSupportDraft({
      kind: "ack",
      key: "fixture:ack",
      messageId: "x",
      stage: "read",
    }, noSearch),
    null,
  );
});
Deno.test("lookup deadline returns a handoff without waiting forever", async () => {
  const keepAlive = setTimeout(() => {}, 4000);
  try {
    equal(
      (await prepareWahaSupportDraft(
        inbound("FIND oil filter"),
        () => new Promise(() => {}),
      ))?.kind,
      "handoff",
    );
  } finally {
    clearTimeout(keepAlive);
  }
});

Deno.test("natural-language product requests use only the extracted catalogue terms", async () => {
  for (
    const [text, expected] of [
      ["Do you stock an oil filter?", "oil filter"],
      ["Please can you find 15208-65F0E?", "15208-65F0E"],
      ["I'm looking for brake pads", "brake pads"],
    ]
  ) {
    const draft = await prepareWahaSupportDraft(
      inbound(text),
      async (query) => {
        equal(query, expected);
        return [{
          stock_item_id: "00000000-0000-4000-8000-000000000101",
          title: "Part",
        }];
      },
    );
    equal(draft?.kind, "catalog");
  }
});

Deno.test("private or multiline requests bypass public catalogue retrieval", async () => {
  let calls = 0;
  for (
    const text of [
      "Can you find my order?",
      "Please can you find invoice 1234?",
      "Find jane@example.test",
      "FIND oil filter\naccount 42",
      "Find chassis number 1234",
    ]
  ) {
    const draft = await prepareWahaSupportDraft(inbound(text), async () => {
      calls++;
      return [];
    });
    equal(draft?.kind, "handoff");
  }
  equal(calls, 0);
});

Deno.test("account requests offer only the fixed signed-in orders route", async () => {
  for (
    const text of [
      "Where is my order? ORD-123",
      "Can you send me my receipt? INV-456",
      "Track my parcel https://untrusted.invalid",
    ]
  ) {
    const draft = await prepareWahaSupportDraft(inbound(text), noSearch);
    equal(draft?.kind, "handoff");
    equal(
      draft?.text.split("\n").at(-1),
      "https://www.nissangtrauto.co.zw/account/orders",
    );
    equal(draft?.productIds.length, 0);
    if (draft?.text.match(/INV-456|ORD-123|untrusted/)) {
      throw Error("Customer content appeared in the destination");
    }
  }
  const ambiguous = await prepareWahaSupportDraft(
    inbound("Track my order and confirm my payment"),
    noSearch,
  );
  equal(ambiguous?.text.includes("/account/orders"), false);
});

Deno.test("return requests use the authenticated returns workflow for staff review", async () => {
  const draft = await prepareWahaSupportDraft(
    inbound("I want to return this part. Invoice PRIVATE-DO-NOT-ECHO"),
    noSearch,
  );
  equal(draft?.kind, "handoff");
  equal(
    draft?.text.split("\n").at(-1),
    "https://www.nissangtrauto.co.zw/account/returns",
  );
  equal(draft?.text.includes("PRIVATE-DO-NOT-ECHO"), false);
  equal(draft?.text.includes("review your request"), true);
});

Deno.test("quotation drafts direct the customer to the staffed parts inbox", async () => {
  const draft = await prepareWahaSupportDraft(
    inbound("Please prepare a quote for two bearings. Ref PRIVATE-DO-NOT-ECHO"),
    noSearch,
  );
  equal(draft?.kind, "handoff");
  equal(
    draft?.text.split("\n").at(-1),
    "https://www.nissangtrauto.co.zw/account/chat?kind=parts&subject=Quotation%20request",
  );
  equal(draft?.text.includes("PRIVATE-DO-NOT-ECHO"), false);
});

Deno.test("existing quotation enquiry leads to verified account access", async () => {
  const draft = await prepareWahaSupportDraft(
    inbound("Can I download my quotation QT-PRIVATE?"),
    noSearch,
  );
  equal(draft?.kind, "handoff");
  equal(draft?.text.split("\n").at(-1), "https://www.nissangtrauto.co.zw/account/quotations");
  equal(draft?.text.includes("QT-PRIVATE"), false);
});
