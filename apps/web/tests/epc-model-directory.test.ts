import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import {
  aggregateEpcModelsFromVehicles,
  cleanEpcModelName,
  deriveEpcRegions,
  deriveEpcYearBuckets,
  filterAndGroupEpcModels,
  formatEpcModelYears,
} from "../lib/epc-model-directory.ts";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

test("cleanEpcModelName strips only one leading Nissan prefix", () => {
  assert.equal(cleanEpcModelName("Nissan 180SX"), "180SX");
  assert.equal(cleanEpcModelName("Nissan Nissan GT-R"), "Nissan GT-R");
  assert.equal(cleanEpcModelName("  Skyline  "), "Skyline");
});

test("aggregateEpcModelsFromVehicles merges all variants, regions, years, and search tokens", () => {
  const models = aggregateEpcModelsFromVehicles([
    {
      model_family: "310/310GX",
      chassis_code: "N10",
      engine_code: "A14",
      year_start: 1978,
      year_end: 1982,
      sales_region: "U.S.A.",
    },
    {
      model_family: "180SX",
      chassis_code: "RS13",
      engine_code: "CA18DET",
      year_start: 1989,
      year_end: 1991,
      sales_region: "Japan",
    },
    {
      model_family: "180SX",
      chassis_code: "RPS13",
      engine_code: "SR20DET",
      year_start: 1994,
      year_end: 2012,
      sales_region: null,
    },
    {
      model_family: "200SX",
      chassis_code: "S12",
      engine_code: "CA18ET",
      year_start: 1983,
      year_end: 1986,
      sales_region: "U.S.A.",
    },
    {
      model_family: "R`Nessa",
      chassis_code: "N30",
      engine_code: "SR20DE",
      year_start: 1997,
      year_end: 2001,
      sales_region: "Japan",
    },
    {
      model_family: "Skyline",
      chassis_code: "BNR34",
      engine_code: "RB26DETT",
      year_start: 1999,
      year_end: 2002,
      sales_region: "Japan",
    },
  ]);

  assert.equal(models.length, 5);
  const sx180 = models.find((m) => m.name === "180SX");
  assert.ok(sx180);
  assert.equal(sx180.slug, "180sx");
  assert.equal(sx180.yearStart, 1989);
  assert.equal(sx180.yearEnd, 2012);
  assert.deepEqual(sx180.regions, ["Japan", "General"]);
  assert.deepEqual(sx180.searchTokens, ["CA18DET", "RPS13", "RS13", "SR20DET"]);
  assert.deepEqual(deriveEpcRegions(models), ["U.S.A.", "Japan", "General"]);
});

test("deriveEpcYearBuckets returns newest decades first and formatEpcModelYears formats ranges", () => {
  const models = aggregateEpcModelsFromVehicles([
    {
      model_family: "280ZX",
      year_start: 1978,
      year_end: 1983,
      sales_region: "U.S.A.",
    },
    {
      model_family: "Nissan GT-R",
      year_start: 2007,
      year_end: 2012,
      sales_region: "Japan",
    },
  ]);
  const buckets = deriveEpcYearBuckets(models);
  assert.deepEqual(
    buckets.map((b) => b.label),
    ["2010 - 2019", "2000 - 2009", "1980 - 1989", "1970 - 1979"],
  );
  assert.equal(formatEpcModelYears(1989, 2012), "1989 - 2012");
  assert.equal(formatEpcModelYears(2009, 2009), "2009");
  assert.equal(formatEpcModelYears(1995, null), "1995 -");
  assert.equal(formatEpcModelYears(null, 2001), "- 2001");
  assert.equal(formatEpcModelYears(null, null), "");
});

test("filterAndGroupEpcModels puts digit groups before letters and filters by region, decade, and search", () => {
  const models = aggregateEpcModelsFromVehicles([
    { model_family: "Skyline", chassis_code: "BNR34", engine_code: "RB26DETT", year_start: 1999, year_end: 2002, sales_region: "Japan" },
    { model_family: "180SX", chassis_code: "RPS13", engine_code: "SR20DET", year_start: 1989, year_end: 1998, sales_region: "Japan" },
    { model_family: "350Z", chassis_code: "Z33", engine_code: "VQ35DE", year_start: 2002, year_end: 2008, sales_region: "U.S.A." },
    { model_family: "R`Nessa", chassis_code: "N30", engine_code: "SR20DE", year_start: 1997, year_end: 2001, sales_region: null },
  ]);

  const allGroups = filterAndGroupEpcModels(models);
  assert.deepEqual(
    allGroups.map((g) => g.initial),
    ["1", "3", "R", "S"],
  );

  const usaGroups = filterAndGroupEpcModels(models, { region: "U.S.A." });
  assert.deepEqual(
    usaGroups.flatMap((g) => g.models.map((m) => m.name)),
    ["350Z"],
  );

  const nineties = deriveEpcYearBuckets(models).find((b) => b.key === "1990-1999");
  assert.ok(nineties);
  const ninetiesGroups = filterAndGroupEpcModels(models, { yearBucket: nineties });
  assert.deepEqual(
    ninetiesGroups.flatMap((g) => g.models.map((m) => m.name)),
    ["180SX", "R`Nessa", "Skyline"],
  );

  const chassisMatch = filterAndGroupEpcModels(models, { query: "bnr34" });
  assert.deepEqual(
    chassisMatch.flatMap((g) => g.models.map((m) => m.name)),
    ["Skyline"],
  );
});

test("POS EPC, staff catalog, and /catalog wire the all-models directory", () => {
  const posScreens = fs.readFileSync(path.join(WEB_ROOT, "components/pos/PosScreens.tsx"), "utf8");
  assert.match(posScreens, /<EpcModelDirectory\b/);
  assert.doesNotMatch(posScreens, /Choose a Nissan model to browse its parts catalogue\./);

  const staffBrowser = fs.readFileSync(path.join(WEB_ROOT, "components/staff-catalog-browser.tsx"), "utf8");
  assert.match(staffBrowser, /<EpcModelDirectory\b/);
  assert.match(staffBrowser, /catalogGatewayGet<\{ vehicles: EpcVehicleMasterLike\[\] \}>\(client, "vehicle-master"/);
  assert.match(staffBrowser, /← All models/);

  const catalogPage = fs.readFileSync(path.join(WEB_ROOT, "app/(storefront)/catalog/page.tsx"), "utf8");
  assert.match(catalogPage, /<StaffCatalogBrowser scheme="light" \/>/);

  const catalogMakerPage = fs.readFileSync(path.join(WEB_ROOT, "app/(storefront)/catalog/[maker]/page.tsx"), "utf8");
  assert.match(catalogMakerPage, /<StaffCatalogBrowser scheme="light" \/>/);
});
