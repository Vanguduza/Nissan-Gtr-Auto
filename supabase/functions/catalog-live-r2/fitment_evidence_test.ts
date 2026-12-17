import { assertEquals } from "jsr:@std/assert@1";
import {
  checkPublishedFitment,
  MAX_CATALOGUE_ROWS,
} from "./fitment_evidence.ts";

const row = { display_oem_number: "15208-65F0E", section_id: "fixture" };

Deno.test("an exact published part supports positive fitment with partial coverage", () => {
  assertEquals(
    checkPublishedFitment([row], "1520865F0E", {
      complete: false,
      rowCount: 10,
    }),
    { status: "VERIFIED_FIT", match: row },
  );
});

Deno.test("only an explicitly complete and intact published catalogue supports non-fit", () => {
  assertEquals(
    checkPublishedFitment([row], "OTHER", { complete: true, rowCount: 1 })
      .status,
    "VERIFIED_NOT_FIT",
  );
  for (const complete of [false, undefined, null, "true"]) {
    assertEquals(
      checkPublishedFitment([row], "OTHER", { complete, rowCount: 1 }).status,
      "FITMENT_UNRESOLVED",
    );
  }
});

Deno.test("row count mismatches, missing references and row caps leave fitment unresolved", () => {
  for (const rows of [[row], [row, {}]]) {
    assertEquals(
      checkPublishedFitment(rows, "OTHER", { complete: true, rowCount: 2 })
        .status,
      "FITMENT_UNRESOLVED",
    );
  }
  const capped = Array(MAX_CATALOGUE_ROWS).fill(row);
  assertEquals(
    checkPublishedFitment(capped, "OTHER", {
      complete: true,
      rowCount: capped.length,
    }).status,
    "FITMENT_UNRESOLVED",
  );
});
