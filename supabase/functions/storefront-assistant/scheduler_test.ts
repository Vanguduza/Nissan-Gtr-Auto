import { parseCursor, runScheduledPage, type Cursor, type PageReceipt } from "./scheduler.ts";
const first = "00000000-0000-0000-0000-000000000001";
const second = "00000000-0000-0000-0000-000000000002";
const receipt = (next: Cursor, failed=0): PageReceipt => ({next,indexed:1,unchanged:0,failed,done:next===null});
function check(value: boolean) { if (!value) throw new Error("Assertion failed"); }
async function rejects(fn: () => unknown) { try { await fn(); } catch { return; } throw new Error("Expected rejection"); }
Deno.test("scheduler advances one bounded page and resets after complete sweep", async () => {
  let saved: Cursor = null;
  const save = (next: Cursor) => { saved = next; return Promise.resolve(); };
  await runScheduledPage(null, (cursor, limit) => { check(cursor===null && limit===5); return Promise.resolve(receipt(first)); }, save);
  check(saved===first);
  await runScheduledPage(first, () => Promise.resolve(receipt(second,1)), save);
  check(saved===second);
  await runScheduledPage(second, () => Promise.resolve(receipt(null)), save);
  check(saved===null);
});
Deno.test("scheduler preserves cursor on invalid or failed page", async () => {
  let writes=0; const save=()=>{ writes++; return Promise.resolve(); };
  await rejects(()=>runScheduledPage(first,()=>Promise.resolve(receipt(first)),save));
  await rejects(()=>runScheduledPage(first,()=>Promise.reject(new Error("unavailable")),save));
  await rejects(()=>runScheduledPage(first,()=>Promise.resolve({...receipt(second),failed:-1}),save));
  check(writes===0);
});
Deno.test("scheduler validates persisted state", async () => {
  check(parseCursor(JSON.stringify({version:1,cursor:first}))===first);
  check(parseCursor('{"version":1,"cursor":null}')===null);
  await rejects(()=>parseCursor('{"version":2,"cursor":null}'));
  await rejects(()=>parseCursor('{"version":1,"cursor":"invalid"}'));
});
