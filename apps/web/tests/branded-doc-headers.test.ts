import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  buildBrandedDocHeaders,
  isPdfContentType,
} from "../lib/branded-doc-headers.ts";

test("buildBrandedDocHeaders includes Authorization, Content-Type, and optional apikey", () => {
  assert.deepEqual(buildBrandedDocHeaders("user-jwt", "anon-key-123"), {
    Authorization: "Bearer user-jwt",
    "Content-Type": "application/json",
    apikey: "anon-key-123",
  });

  assert.deepEqual(buildBrandedDocHeaders("user-jwt", "   "), {
    Authorization: "Bearer user-jwt",
    "Content-Type": "application/json",
  });

  assert.deepEqual(buildBrandedDocHeaders("user-jwt", null), {
    Authorization: "Bearer user-jwt",
    "Content-Type": "application/json",
  });
});

test("isPdfContentType accepts PDF media types with parameters and rejects HTML/JSON", () => {
  assert.equal(isPdfContentType("application/pdf"), true);
  assert.equal(isPdfContentType("application/pdf; charset=utf-8"), true);
  assert.equal(isPdfContentType("APPLICATION/PDF"), true);
  assert.equal(isPdfContentType("text/html; charset=utf-8"), false);
  assert.equal(isPdfContentType("application/json"), false);
  assert.equal(isPdfContentType(null), false);
});

test("all render-branded-doc browser callers send buildBrandedDocHeaders", () => {
  for (const rel of [
    "lib/quotation-pdf.ts",
    "lib/staff-hr.ts",
    "lib/staff-finance.ts",
  ]) {
    const source = readFileSync(path.resolve(process.cwd(), rel), "utf-8");
    assert.ok(
      source.includes("render-branded-doc"),
      `${rel} should call render-branded-doc`,
    );
    assert.ok(
      source.includes("buildBrandedDocHeaders("),
      `${rel} must use buildBrandedDocHeaders to supply the required apikey header`,
    );
  }
});
