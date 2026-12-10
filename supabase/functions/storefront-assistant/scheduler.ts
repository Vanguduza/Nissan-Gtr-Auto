// Bounded, resumable index maintenance for a single trusted scheduler instance.
import { indexPage } from "./indexer.ts";
export type PageReceipt = Awaited<ReturnType<typeof indexPage>>;
const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export type Cursor = string | null;
export function parseCursor(raw: string): Cursor {
  const state = JSON.parse(raw);
  if (state?.version !== 1 || !(state.cursor === null || (typeof state.cursor === "string" && uuid.test(state.cursor)))) throw new Error("Invalid scheduler state");
  return state.cursor;
}
export async function runScheduledPage(cursor: Cursor, execute: (cursor: Cursor, limit: number) => Promise<PageReceipt>, persist: (cursor: Cursor) => Promise<void>) {
  if (cursor !== null && !uuid.test(cursor)) throw new Error("Invalid starting cursor");
  const page = await execute(cursor, 5);
  for (const n of [page.indexed, page.unchanged, page.failed]) if (!Number.isSafeInteger(n) || n < 0) throw new Error("Invalid index receipt");
  if (typeof page.done !== "boolean" || (page.done ? page.next !== null : typeof page.next !== "string" || !uuid.test(page.next) || (cursor !== null && page.next <= cursor))) throw new Error("Invalid index cursor progression");
  // A page-level exception leaves the prior cursor intact. Individual source
  // failures are reported and retried in the next complete reconciliation sweep.
  await persist(page.next);
  return page;
}
if (import.meta.main) {
  const path = Deno.args[0];
  if (!path || !path.startsWith("/")) throw new Error("Absolute scheduler state path required");
  let cursor: Cursor = null;
  try { cursor = parseCursor(await Deno.readTextFile(path)); }
  catch (error) { if (!(error instanceof Deno.errors.NotFound)) throw error; }
  const result = await runScheduledPage(cursor, indexPage, async next => {
    const temp = path + ".tmp";
    await Deno.writeTextFile(temp, JSON.stringify({version: 1, cursor: next}) + "\n", {mode: 0o600});
    await Deno.rename(temp, path);
  });
  console.log(JSON.stringify(result));
  if (result.failed) Deno.exit(1);
}
