import assert from "node:assert/strict";
import { test } from "node:test";
import { purchaseGroups, quoteValueUsd, type PurchaseListLine, type SupplierQuote } from "../lib/purchase-list";
import { canAccessPath } from "../lib/staff-auth";
import { createPreviewPosGateway } from "../lib/pos/preview-gateway";

const quote = (supplierId: string, unitPrice: number, currency: "USD" | "ZIG" = "USD", exchangeRate = 1): SupplierQuote => ({ supplierId, unitPrice, currency, exchangeRate, reference: "Quotation A", deliveryDays: 7 });
const line = (id: string, quotes: SupplierQuote[], selectedQuote = 0): PurchaseListLine => ({ lineId: id, supplierId: quotes[0].supplierId, stock_item_id: id, uom_id: "each", qty: 2, unit_price: quotes[0].unitPrice, quotes, selectedQuote });

test("purchase list splits selected quotes by supplier and currency and retains comparison evidence", () => {
  const first = line("a", [quote("supplier-a", 20), quote("supplier-b", 240, "ZIG", 24)], 1);
  const groups = purchaseGroups([first, line("b", [quote("supplier-a", 10)]), line("c", [quote("supplier-b", 120, "ZIG", 24)])]);
  assert.equal(groups.length, 2);
  const zig = groups.find((g) => g.supplierId === "supplier-b")!;
  assert.equal(zig.currency, "ZIG");
  assert.equal(zig.exchangeRate, 24);
  assert.equal(zig.lines.length, 2);
  assert.equal(zig.lines[0].unit_price, 240);
  assert.equal(zig.quotationComparison[0].quotes.length, 2);
  assert.equal(zig.quotationComparison[0].selectedQuote, 1);
  assert.equal(quoteValueUsd(first.quotes[1]), 10);
});

test("purchase lists reject missing selected quotes and invalid numeric values", () => {
  assert.throws(() => purchaseGroups([{ ...line("a",[quote("s", 1)]), selectedQuote: null }]));
  assert.throws(() => purchaseGroups([{ ...line("a",[quote("s", 1)]), qty: Infinity }]));
  assert.throws(() => purchaseGroups([line("a",[quote("s", 1,"ZIG",0)])]));
});

test("AI settings route requires administrator, overview reports require staff", () => {
  assert.equal(canAccessPath({ isStaff: true, roles: ["warehouse"] }, "/staff/intelligence/settings"), false);
  assert.equal(canAccessPath({ isStaff: true, roles: ["admin"] }, "/staff/intelligence/settings"), true);
  assert.equal(canAccessPath({ isStaff: false, roles: ["admin"] }, "/staff/overview/payment-mix"), false);
  assert.equal(canAccessPath({ isStaff: true, roles: ["finance"] }, "/staff/intelligence"), true);
});

test("preview fixed discount reconciles exact cents and rejects invalid amounts", async () => {
  const gateway = createPreviewPosGateway();
  const result = await gateway.openCart({ warehouseId: "wh-main", currency: "USD", fulfillmentMode: "immediate" });
  assert.ok(result.ok);
  const search = await gateway.searchParts("15208-65F0A", null);
  assert.ok(search.ok && search.data.length);
  const added = await gateway.addPart(result.data.id, search.data[0], 3);
  assert.ok(added.ok);
  const before = added.data.lines.reduce((sum, l) => sum + l.lineTotal, 0);
  const governed = { reasonCode: "promotion", notes: "Test", manager: null };
  const discounted = await gateway.applyFixedDiscount(result.data.id, 0.77, governed);
  assert.ok(discounted.ok, discounted.ok ? "" : discounted.error);
  const after = discounted.data.lines.reduce((sum, l) => sum + l.lineTotal, 0);
  assert.equal(Math.round((before - after)*100), 77);
  assert.equal((await gateway.applyFixedDiscount(result.data.id, before + 1, governed)).ok, false);
  assert.equal((await gateway.applyFixedDiscount(result.data.id, 0.001, governed)).ok, false);
});


test("EPC automatically selects exact sale variant even when regional rows share a chassis and engine", async () => {
  const { selectEpcVariant } = await import("../lib/pos/epc");
  const variants = [
    { slug: "region-z", chassisCode: "D40", engineCode: "YD25", yearLabel: "Europe" },
    { slug: "region-a", chassisCode: "D40", engineCode: "YD25", yearLabel: "Japan" },
    { slug: "region-b", chassisCode: "D40", engineCode: "QR25", yearLabel: null },
    { slug: "chassis-only", chassisCode: "T30", engineCode: null, yearLabel: null },
  ];
  assert.equal(selectEpcVariant(variants, " d40 ", "yd25", null)?.slug, "region-a");
  assert.equal(selectEpcVariant(variants, "D40", "YD25", "region-z")?.slug, "region-z");
  assert.equal(selectEpcVariant(variants, "D40", "QR25", "region-z")?.slug, "region-b");
  assert.equal(selectEpcVariant(variants, "D40", "", null), null);
  assert.equal(selectEpcVariant(variants, "T30", "", null)?.slug, "chassis-only");
  assert.equal(selectEpcVariant(variants, "", "YD25", null), null);
  assert.equal(selectEpcVariant(variants, "D40", "UNKNOWN", "region-z"), null);
});
