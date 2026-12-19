import assert from "node:assert/strict";
import test from "node:test";
import { createPreviewPosGateway } from "../lib/pos/preview-gateway";
import { sortSellingWarehouses } from "../lib/pos/supabase-gateway";

test("sortSellingWarehouses prefers explicit env id, then WH2 storefloor, then MAIN", () => {
  const rows = [
    { id: "wh-main", code: "MAIN", name: "Main Store", roleCode: "WH1" },
    { id: "wh-yard", code: "YARD", name: "Yard", roleCode: null },
    { id: "wh-floor", code: "WH2", name: "Warehouse 2 — Storefloor", roleCode: "WH2" },
  ];
  assert.deepEqual(
    sortSellingWarehouses(rows).map((w) => w.id),
    ["wh-floor", "wh-main", "wh-yard"],
  );
  assert.deepEqual(
    sortSellingWarehouses(rows, "wh-yard").map((w) => w.id),
    ["wh-yard", "wh-floor", "wh-main"],
  );
});

test("preview dual till supports USD + ZiG drawers independently, $0 close, and paired handover with auto clock-in", async () => {
  const gw = createPreviewPosGateway();
  const opened = await gw.openDualTill("wh-main", "dev-1", 0, 0);
  assert.equal(opened.ok, true);
  if (!opened.ok) return;
  assert.equal(opened.data.length, 2);
  const usd = opened.data.find((t) => t.currency === "USD")!;
  const zig = opened.data.find((t) => t.currency === "ZIG")!;
  assert.ok(usd && zig);
  assert.equal(usd.drawerGroupId, zig.drawerGroupId);

  const opsBefore = await gw.listHandoverOperators();
  assert.equal(opsBefore.ok, true);
  if (!opsBefore.ok) return;
  const unlogged = opsBefore.data.find((o) => o.userId === "op-2")!;
  assert.equal(unlogged.isClockedIn, false);
  assert.equal(unlogged.hasLoggedIn, false);

  const hand = await gw.handoverTill(usd.id, "op-2", "Start shift", { identifier: "manager", password: "preview" });
  assert.equal(hand.ok, true);

  const active = await gw.listMyTills("dev-1");
  assert.equal(active.ok, true);
  if (!active.ok) return;
  assert.equal(active.data.every((t) => t.operatorUserId === "op-2"), true);

  const opsAfter = await gw.listHandoverOperators();
  assert.equal(opsAfter.ok, true);
  if (!opsAfter.ok) return;
  assert.equal(opsAfter.data.find((o) => o.userId === "op-2")?.isClockedIn, true);

  // Per-drawer cash movements remain independent and $0.00 drawer closes cleanly.
  const cashIn = await gw.recordCashMovement(zig.id, "cash_in", 250, "float_top_up", null, null);
  assert.equal(cashIn.ok, true);
  const closeUsd = await gw.closeTill(usd.id, [{ denomination: 1, quantity: 0 }], null, null);
  assert.equal(closeUsd.ok, true);
  if (!closeUsd.ok) return;
  assert.equal(closeUsd.data.status, "closed");
  assert.equal(closeUsd.data.countedCash, 0);
  assert.equal(closeUsd.data.expectedCash, 0);

  const closeZig = await gw.closeTill(zig.id, [{ denomination: 100, quantity: 2 }, { denomination: 50, quantity: 1 }], null, null);
  assert.equal(closeZig.ok, true);
  if (!closeZig.ok) return;
  assert.equal(closeZig.data.status, "closed");
  assert.equal(closeZig.data.expectedCash, 250);
});

test("preview addPart merges duplicate items into a single cart line", async () => {
  const gw = createPreviewPosGateway();
  const cart = await gw.openCart({ warehouseId: "wh-main", currency: "USD", fulfillmentMode: "immediate" });
  assert.equal(cart.ok, true);
  if (!cart.ok) return;
  const part = {
    stockItemId: "p-1",
    oemPartNumber: "15208-65F0A",
    name: "Oil Filter",
    price: { amount: 12.5, currency: "USD" as const },
    saleableQty: 42,
    imageUrl: null,
  };
  const first = await gw.addPart(cart.data.id, part, 1);
  assert.equal(first.ok, true);
  const second = await gw.addPart(cart.data.id, part, 2);
  assert.equal(second.ok, true);
  if (!second.ok) return;
  assert.equal(second.data.lines.length, 1);
  assert.equal(second.data.lines[0]!.qty, 3);
  assert.equal(second.data.lines[0]!.lineTotal, 37.5);
});
