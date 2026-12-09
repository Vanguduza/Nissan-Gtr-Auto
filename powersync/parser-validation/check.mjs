import fs from "node:fs";
import assert from "node:assert/strict";
import { parseSyncConfig } from "@powersync/service-sync-rules";

const raw = fs.readFileSync(process.argv[2], "utf8");
const input = JSON.parse(raw);
const result = parseSyncConfig(raw, { defaultSchema: "public", throwOnError: false });
const diagnostics = result.errors.map(e => ({type: e.type, message: e.message}));
assert.deepEqual(diagnostics, [], "PowerSync parser errors or warnings");
const expected = Object.keys(input.streams).map(k => k.replace(/^management_/, "")).sort();
const observed = Object.keys(result.config.debugGetOutputTables()).sort();
assert.equal(expected.length, 20);
assert.deepEqual(observed, expected, "Client-visible table identity changed");
console.log("PowerSync parser accepted 20 streams and exact table names, zero diagnostics");
