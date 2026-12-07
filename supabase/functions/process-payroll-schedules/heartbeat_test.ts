import { assertEquals } from "jsr:@std/assert@1";
import { createClient } from "npm:@supabase/supabase-js@2";
import { touchPayrollHeartbeat } from "./heartbeat.ts";

Deno.test("native Supabase RPC thenable is awaited exactly once", async () => {
  let calls = 0;
  const warnings: string[] = [];
  const client = createClient("https://fixture.invalid", "synthetic-fixture-only", {
    auth: { autoRefreshToken: false, persistSession: false },
    global: { fetch: async (input, init) => {
      calls++;
      assertEquals(new URL(String(input)).pathname, "/rest/v1/rpc/touch_ai_worker_schedule");
      assertEquals(JSON.parse(String(init?.body)), { p_worker_key: "process_payroll_schedules" });
      return new Response("null", { status: 200, headers: { "Content-Type": "application/json" } });
    } },
  });
  const builder = client.rpc("touch_ai_worker_schedule", { p_worker_key: "process_payroll_schedules" });
  assertEquals(typeof (builder as unknown as { catch?: unknown }).catch, "undefined");
  await touchPayrollHeartbeat(() => builder, (message) => warnings.push(message));
  assertEquals(calls, 1);
  assertEquals(warnings, []);
});

Deno.test("RPC rejection result cannot turn committed work into an error", async () => {
  let calls = 0;
  const warnings: string[] = [];
  await touchPayrollHeartbeat(() => {
    calls++;
    return Promise.resolve({ error: { message: "synthetic private detail" } });
  }, (message) => warnings.push(message));
  assertEquals(calls, 1);
  assertEquals(warnings, ["Payroll schedule heartbeat failed"]);
});

Deno.test("transport exception is sanitized and never retried", async () => {
  let calls = 0;
  const warnings: string[] = [];
  await touchPayrollHeartbeat(() => {
    calls++;
    return Promise.reject(new Error("synthetic private detail"));
  }, (message) => warnings.push(message));
  assertEquals(calls, 1);
  assertEquals(warnings, ["Payroll schedule heartbeat transport failed"]);
});
