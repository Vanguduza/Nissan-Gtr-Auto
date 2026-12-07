import { assertEquals } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { hasCurrentStaffSession } from "./current_staff_session.ts";

Deno.test("user-scoped staff session RPCs keep the caller JWT", async () => {
  const calls: string[] = [];
  const caller = "Bearer synthetic-fixture-token";
  const client = createClient("https://fixture.invalid", "synthetic-fixture-only", {
    auth: { persistSession: false, autoRefreshToken: false },
    global: {
      headers: { Authorization: caller },
      fetch: async (input, init) => {
        const name = new URL(String(input)).pathname.split("/").at(-1)!;
        calls.push(name);
        assertEquals(new Headers(init?.headers).get("Authorization"), caller);
        if (name === "has_staff_role") {
          assertEquals(JSON.parse(String(init?.body)), {
            roles: ["admin", "finance", "warehouse", "sales", "dispatcher", "hr", "driver"],
          });
        }
        return new Response(name === "has_staff_role" ? "true" : "false", {
          headers: { "Content-Type": "application/json" },
        });
      },
    },
  });
  assertEquals(await hasCurrentStaffSession(client), true);
  assertEquals(calls.sort(), ["has_staff_role", "is_staff"]);
});

Deno.test("canonical profile staff permission is sufficient", async () => {
  const client = { rpc: (name: string) => Promise.resolve({ data: name === "is_staff", error: null }) };
  assertEquals(await hasCurrentStaffSession(client), true);
});

Deno.test("pending password rotation and stale sessions are denied", async () => {
  const client = { rpc: () => Promise.resolve({ data: false, error: null }) };
  assertEquals(await hasCurrentStaffSession(client), false);
});

Deno.test("permission infrastructure errors fail closed even with another positive result", async () => {
  const client = { rpc: (name: string) => Promise.resolve(
    name === "is_staff" ? { data: true, error: null } : { data: null, error: "fixture failure" }
  ) };
  assertEquals(await hasCurrentStaffSession(client), false);
});

Deno.test("non-boolean authorization data and transport exceptions are rejected", async () => {
  assertEquals(await hasCurrentStaffSession({ rpc: () => Promise.resolve({ data: "true", error: null }) }), false);
  assertEquals(await hasCurrentStaffSession({ rpc: () => Promise.reject(new Error("fixture")) }), false);
});
