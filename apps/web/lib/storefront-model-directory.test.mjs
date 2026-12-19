import test from "node:test";
import assert from "node:assert/strict";
import { storefrontDirectoryModels } from "./storefront-model-directory.ts";

test("storefront directory groups vehicle master rows into one entry per model", () => {
  const row = (modelVariant, productionYear, chassisCode, engineCode = null) => ({
    id: modelVariant + productionYear,
    vinPrefix: null,
    chassisCode,
    engineCode,
    productionYear,
    modelVariant,
  });
  const { models, variantBySlug } = storefrontDirectoryModels([
    row("Nissan X-Trail", 2014, "T32", "QR25DE"),
    row("Nissan X-Trail", 2001, "T30"),
    row("Nissan 180SX", 1989, "RPS13"),
  ]);
  assert.deepEqual(models.map((m) => m.name), ["180SX", "X-Trail"]);
  const xtrail = models.find((m) => m.name === "X-Trail");
  assert.equal(xtrail.yearStart, 2001);
  assert.equal(xtrail.yearEnd, 2014);
  assert.ok(xtrail.searchTokens.includes("T32"));
  assert.equal(variantBySlug.get(xtrail.slug), "Nissan X-Trail");
});
