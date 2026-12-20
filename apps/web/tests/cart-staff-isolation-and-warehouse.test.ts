import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { SupabaseClient } from "@gtr/supabase-client";
import { loadOpenCart, loadOwnCustomer } from "../lib/customer-storefront.ts";

type QueryLog = { table: string; filters: Array<[string, unknown]> };

function makeScopedClient(opts: {
  userId: string | null;
  customer: { id: string; profile_id: string } | null;
  cart?: { id: string; customer_id: string; status: string; channel: string } | null;
}) {
  const logs: QueryLog[] = [];
  const client = {
    auth: {
      async getSession() {
        return {
          data: { session: opts.userId ? { user: { id: opts.userId } } : null },
          error: null,
        };
      },
    },
    from(table: string) {
      const log: QueryLog = { table, filters: [] };
      logs.push(log);
      const chain = {
        eq(col: string, val: unknown) {
          log.filters.push([col, val]);
          return chain;
        },
        order() {
          return chain;
        },
        limit() {
          return chain;
        },
        async maybeSingle() {
          if (table === "customers") return { data: opts.customer, error: null };
          if (table === "pos_carts") return { data: opts.cart ?? null, error: null };
          return { data: null, error: null };
        },
      };
      return {
        select() {
          return chain;
        },
      };
    },
  };
  return { client: client as unknown as SupabaseClient, logs };
}

test("loadOwnCustomer filters customers by session user profile_id", async () => {
  const { client, logs } = makeScopedClient({
    userId: "user-123",
    customer: { id: "cust-456", profile_id: "user-123" },
  });
  const res = await loadOwnCustomer(client);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.data?.id, "cust-456");
  assert.equal(logs.length, 1);
  assert.equal(logs[0].table, "customers");
  assert.deepEqual(logs[0].filters, [["profile_id", "user-123"]]);
});

test("loadOpenCart returns null without querying pos_carts for staff accounts with no customer profile", async () => {
  const { client, logs } = makeScopedClient({
    userId: "staff-admin-uid",
    customer: null,
    cart: { id: "other-cust-cart", customer_id: "other-cust", status: "open", channel: "storefront" },
  });
  const res = await loadOpenCart(client);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.data, null);
  assert.deepEqual(
    logs.map((l) => l.table),
    ["customers"],
  );
});

test("loadOpenCart scopes pos_carts lookup by own customer_id", async () => {
  const { client, logs } = makeScopedClient({
    userId: "user-abc",
    customer: { id: "cust-xyz", profile_id: "user-abc" },
    cart: { id: "cart-1", customer_id: "cust-xyz", status: "open", channel: "storefront" },
  });
  const res = await loadOpenCart(client);
  assert.equal(res.ok, true);
  if (!res.ok) return;
  assert.equal(res.data?.id, "cart-1");
  const cartQuery = logs.find((l) => l.table === "pos_carts");
  assert.ok(cartQuery);
  assert.deepEqual(cartQuery.filters, [
    ["customer_id", "cust-xyz"],
    ["status", "open"],
    ["channel", "storefront"],
  ]);
});

test("web storefront, staff, and procurement UI contain zero 'Warehouse 2' strings", () => {
  const roots = [
    path.resolve(import.meta.dirname, "../components"),
    path.resolve(import.meta.dirname, "../app"),
    path.resolve(import.meta.dirname, "../lib"),
    path.resolve(import.meta.dirname, "../../../packages/procurement/src"),
  ];
  const hits: string[] = [];
  const walk = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (/\.(ts|tsx|js|jsx|mjs)$/.test(entry.name)) {
        const text = fs.readFileSync(full, "utf8");
        if (/warehouse 2/i.test(text) || /Shop ↔ WH2/.test(text)) hits.push(full);
      }
    }
  };
  for (const r of roots) walk(r);
  assert.deepEqual(hits, []);
});
