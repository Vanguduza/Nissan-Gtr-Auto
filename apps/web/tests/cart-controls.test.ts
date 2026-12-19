import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import type { SupabaseClient } from "@gtr/supabase-client";
import {
  CART_CHANGED_EVENT,
  countGuestCartItems,
  countPrimaryCartItems,
  formatCartBadgeCount,
  isEditableCartLine,
} from "../lib/cart-count.ts";
import {
  cancelCustomerCommerceOrder,
  setCustomerCartLineQty,
} from "../lib/customer-storefront.ts";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("isEditableCartLine excludes core charges, dependent child lines, and kit components", () => {
  assert.equal(isEditableCartLine({ is_core_charge: false, parent_line_id: null, kit_line_kind: null }), true);
  assert.equal(isEditableCartLine({ is_core_charge: false, parent_line_id: null, kit_line_kind: "header" }), true);
  assert.equal(isEditableCartLine({ is_core_charge: true, parent_line_id: null, kit_line_kind: null }), false);
  assert.equal(isEditableCartLine({ is_core_charge: false, parent_line_id: "line-1", kit_line_kind: null }), false);
  assert.equal(isEditableCartLine({ is_core_charge: false, parent_line_id: null, kit_line_kind: "component" }), false);
});

test("countPrimaryCartItems sums only primary positive lines", () => {
  assert.equal(countPrimaryCartItems([]), 0);
  assert.equal(
    countPrimaryCartItems([
      { qty: 2, is_core_charge: false, parent_line_id: null, kit_line_kind: null },
      { qty: 2, is_core_charge: true, parent_line_id: "p1", kit_line_kind: null },
      { qty: 4, is_core_charge: false, parent_line_id: "p2", kit_line_kind: "component" },
      { qty: "3", is_core_charge: false, parent_line_id: null, kit_line_kind: "header" },
      { qty: -1, is_core_charge: false, parent_line_id: null, kit_line_kind: null },
      { qty: "bad", is_core_charge: false, parent_line_id: null, kit_line_kind: null },
    ]),
    5,
  );
});

test("countGuestCartItems and formatCartBadgeCount handle edge cases", () => {
  assert.equal(countGuestCartItems([]), 0);
  assert.equal(countGuestCartItems([{ qty: 1 }, { qty: 3 }]), 4);
  assert.equal(formatCartBadgeCount(0), null);
  assert.equal(formatCartBadgeCount(-2), null);
  assert.equal(formatCartBadgeCount(Number.NaN), null);
  assert.equal(formatCartBadgeCount(1), "1");
  assert.equal(formatCartBadgeCount(99), "99");
  assert.equal(formatCartBadgeCount(100), "99+");
});

test("setCustomerCartLineQty validates qty and forwards RPC arguments", async () => {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const okClient = {
    async rpc(fn: string, args: Record<string, unknown>) {
      calls.push({ fn, args });
      return { data: args.p_line_id, error: null };
    },
  } as unknown as SupabaseClient;

  const bad = await setCustomerCartLineQty(okClient, "line-1", -1);
  assert.equal(bad.ok, false);
  assert.equal(calls.length, 0);

  const ok = await setCustomerCartLineQty(okClient, "line-1", 3);
  assert.deepEqual(ok, { ok: true, data: "line-1" });
  assert.deepEqual(calls, [{ fn: "set_customer_cart_line_qty", args: { p_line_id: "line-1", p_qty: 3 } }]);

  const failClient = {
    async rpc() {
      return { data: null, error: { message: "cart is locked by checkout" } };
    },
  } as unknown as SupabaseClient;
  const failed = await setCustomerCartLineQty(failClient, "line-1", 0);
  assert.deepEqual(failed, { ok: false, error: "cart is locked by checkout" });
});

test("header, bottom nav, signed-in cart, and guest cart wire count badges and quantity/remove controls", () => {
  assert.equal(CART_CHANGED_EVENT, "gtr:cart-changed");

  const header = fs.readFileSync(path.join(WEB_ROOT, "components/site-header.tsx"), "utf8");
  assert.match(header, /useStorefrontCustomer\(\)/);
  assert.match(header, /formatCartBadgeCount\(cartCount\)/);
  assert.match(header, /styles\.cartBadge/);

  const bottomNav = fs.readFileSync(path.join(WEB_ROOT, "components/storefront-bottom-nav.tsx"), "utf8");
  assert.match(bottomNav, /useStorefrontCustomer\(\)/);
  assert.match(bottomNav, /formatCartBadgeCount\(cartCount\)/);
  assert.match(bottomNav, /styles\.badge/);

  const cartCheckout = fs.readFileSync(path.join(WEB_ROOT, "components/cart-checkout.tsx"), "utf8");
  assert.match(cartCheckout, /setCustomerCartLineQty\(/);
  assert.match(cartCheckout, /Decrease quantity for/);
  assert.match(cartCheckout, /Increase quantity for/);
  assert.match(cartCheckout, /from cart/);
  assert.match(cartCheckout, /notifyCartChanged\(\)/);
  assert.match(cartCheckout, /<Trash2\b/);
  assert.doesNotMatch(cartCheckout, /<span>\s*Remove\s*<\/span>/);
  const signedInRemoveIdx = cartCheckout.indexOf("Remove ${title} from cart");
  const signedInQtyIdx = cartCheckout.indexOf("Quantity for ${title}");
  assert.ok(signedInRemoveIdx !== -1 && signedInQtyIdx !== -1 && signedInRemoveIdx < signedInQtyIdx);
  const signedInRemoveTag = cartCheckout.slice(cartCheckout.lastIndexOf("<button", signedInRemoveIdx), cartCheckout.indexOf("</button>", signedInRemoveIdx));
  assert.doesNotMatch(signedInRemoveTag, /\btitle=/);

  const guestCart = fs.readFileSync(path.join(WEB_ROOT, "components/guest-cart-checkout.tsx"), "utf8");
  assert.match(guestCart, /Decrease quantity for/);
  assert.match(guestCart, /Increase quantity for/);
  assert.match(guestCart, /from cart/);
  assert.match(guestCart, /notifyCartChanged\(\)/);
  assert.match(guestCart, /<Trash2\b/);
  assert.doesNotMatch(guestCart, /<span>\s*Remove\s*<\/span>/);
  const guestRemoveIdx = guestCart.indexOf("Remove ${title} from cart");
  const guestQtyIdx = guestCart.indexOf("Quantity for ${title}");
  assert.ok(guestRemoveIdx !== -1 && guestQtyIdx !== -1 && guestRemoveIdx < guestQtyIdx);
  const guestRemoveTag = guestCart.slice(guestCart.lastIndexOf("<button", guestRemoveIdx), guestCart.indexOf("</button>", guestRemoveIdx));
  assert.doesNotMatch(guestRemoveTag, /\btitle=/);

  const addButton = fs.readFileSync(path.join(WEB_ROOT, "components/add-to-cart-button.tsx"), "utf8");
  assert.match(addButton, /notifyCartChanged\(\)/);
  assert.doesNotMatch(cartCheckout, /Boolean\(cart\?\.checkout_order_id\)/);
  assert.doesNotMatch(cartCheckout, /controlsDisabled\s*\|\|\s*qty\s*<=\s*1/);
  assert.doesNotMatch(guestCart, /busy\s*\|\|\s*line\.qty\s*<=\s*1/);
  assert.match(cartCheckout, /cancelCustomerCommerceOrder\(/);
  const orderDetail = fs.readFileSync(path.join(WEB_ROOT, "components/order-detail.tsx"), "utf8");
  assert.match(orderDetail, /Cancel order &amp; edit cart/);
  assert.match(orderDetail, /cancelCustomerCommerceOrder\(/);
});

test("cancelCustomerCommerceOrder handles RPC cancel, Edge cancel, paid response, and in-flight errors", async () => {
  const rpcOnlyClient = {
    async rpc() {
      return { data: { ok: true, state: "cancelled", order_id: "ord-1" }, error: null };
    },
    functions: {
      async invoke() {
        throw new Error("should not invoke Edge when RPC already cancelled");
      },
    },
  } as unknown as SupabaseClient;
  assert.deepEqual(await cancelCustomerCommerceOrder(rpcOnlyClient, "ord-1"), {
    ok: true,
    data: { state: "cancelled" },
  });

  const edgeCancelCalls: unknown[] = [];
  const edgeOkClient = {
    async rpc() {
      return { data: { ok: false, state: "provider_check_required", order_id: "ord-2" }, error: null };
    },
    functions: {
      async invoke(fn: string, opts: { body: unknown }) {
        edgeCancelCalls.push({ fn, body: opts.body });
        return { data: { ok: true, state: "cancelled", order_id: "ord-2" }, error: null };
      },
    },
  } as unknown as SupabaseClient;
  assert.deepEqual(await cancelCustomerCommerceOrder(edgeOkClient, "ord-2"), {
    ok: true,
    data: { state: "cancelled" },
  });
  assert.deepEqual(edgeCancelCalls, [
    { fn: "paynow-initiate", body: { action: "cancel_unpaid_order", commerce_order_id: "ord-2" } },
  ]);

  const paidClient = {
    async rpc() {
      return { data: { ok: false, state: "provider_check_required", order_id: "ord-3" }, error: null };
    },
    functions: {
      async invoke() {
        return {
          data: null,
          error: {
            message: "Edge returned non-2xx",
            context: new Response(JSON.stringify({ ok: false, state: "paid", error: "Already paid" }), {
              status: 409,
              headers: { "Content-Type": "application/json" },
            }),
          },
        };
      },
    },
  } as unknown as SupabaseClient;
  assert.deepEqual(await cancelCustomerCommerceOrder(paidClient, "ord-3"), {
    ok: true,
    data: { state: "paid" },
  });

  const inFlightClient = {
    async rpc() {
      return { data: { ok: false, state: "provider_check_required", order_id: "ord-4" }, error: null };
    },
    functions: {
      async invoke() {
        return {
          data: null,
          error: {
            message: "Edge returned non-2xx",
            context: new Response(
              JSON.stringify({ ok: false, state: "in_flight", error: "Prompt still awaiting confirmation" }),
              { status: 409, headers: { "Content-Type": "application/json" } },
            ),
          },
        };
      },
    },
  } as unknown as SupabaseClient;
  assert.deepEqual(await cancelCustomerCommerceOrder(inFlightClient, "ord-4"), {
    ok: false,
    error: "Prompt still awaiting confirmation",
  });
});
