import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  CATALOG_NISSAN_MODELS,
  modelArtworkFilename,
} from "./storefront-model-art.ts";

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
);
const artworkDir = path.join(repoRoot, "supabase", "vehicle-artwork");

test("every one of the 93 catalog Nissan models resolves to an existing canonical WebP hero image", () => {
  assert.equal(CATALOG_NISSAN_MODELS.length, 93);
  const missing = [];
  for (const model of CATALOG_NISSAN_MODELS) {
    const file = modelArtworkFilename(model);
    if (!file) {
      missing.push(`${model} -> null`);
      continue;
    }
    const full = path.join(artworkDir, file);
    if (!fs.existsSync(full)) {
      missing.push(`${model} -> missing ${file}`);
    }
  }
  assert.deepEqual(missing, []);
});

test("generation overrides select the matching chassis hero artwork", () => {
  assert.equal(modelArtworkFilename("Nissan Navara", "D22"), "nissan_navara_d22.webp");
  assert.equal(modelArtworkFilename("Nissan Navara", "D40"), "nissan_navara_d40.webp");
  assert.equal(modelArtworkFilename("Nissan Navara", "D23"), "nissan_navara_d23.webp");
  assert.equal(modelArtworkFilename("Nissan GT-R", "BNR34"), "nissan_gt_r_r34.webp");
  assert.equal(modelArtworkFilename("Nissan X-Trail", "T31"), "nissan_x_trail_t31.webp");
  assert.equal(modelArtworkFilename("Nissan Elgrand", "E51"), "nissan_elgrand_e51.webp");
});
