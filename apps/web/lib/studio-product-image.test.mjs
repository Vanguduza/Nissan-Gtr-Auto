import test from "node:test";
import assert from "node:assert/strict";
import { segmentAndEnhanceRgba } from "./studio-product-image.ts";

function makeRawScene(width, height, bg, fg, box) {
  const data = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      const inBox = x >= box.x0 && x <= box.x1 && y >= box.y0 && y <= box.y1;
      const c = inBox ? fg : bg;
      data[i] = c[0];
      data[i + 1] = c[1];
      data[i + 2] = c[2];
      data[i + 3] = 255;
    }
  }
  return { width, height, data };
}

test("studio_white isolates foreground object from workshop background and computes tight crop box", () => {
  const scene = makeRawScene(
    60,
    60,
    [138, 128, 114],
    [24, 30, 38],
    { x0: 18, y0: 16, x1: 42, y1: 44 },
  );
  const res = segmentAndEnhanceRgba(scene, { mode: "studio_white", tolerance: 32, strength: "balanced" });
  assert.equal(res.backgroundRemoved, true);
  // Corner background pixel becomes transparent.
  assert.equal(res.data[3], 0);
  // Center foreground pixel stays opaque.
  const centerIdx = (30 * 60 + 30) * 4;
  assert.equal(res.data[centerIdx + 3], 255);
  // Crop box wraps the object tightly (not the full 60x60 frame).
  assert.ok(res.cropBox.width <= 32, `expected narrow crop, got ${res.cropBox.width}`);
  assert.ok(res.cropBox.height <= 36, `expected short crop, got ${res.cropBox.height}`);
  assert.ok(res.foregroundFraction > 0.15 && res.foregroundFraction < 0.35);
});

test("studio_white falls back gracefully when foreground would be empty", () => {
  const blank = makeRawScene(
    30,
    30,
    [240, 240, 240],
    [240, 240, 240],
    { x0: 10, y0: 10, x1: 20, y1: 20 },
  );
  const res = segmentAndEnhanceRgba(blank, { mode: "studio_white", tolerance: 34 });
  assert.equal(res.backgroundRemoved, false);
  assert.equal(res.cropBox.width, 30);
  assert.equal(res.cropBox.height, 30);
});

test("enhance_only keeps background opaque while stretching contrast", () => {
  const scene = makeRawScene(
    32,
    32,
    [160, 155, 145],
    [60, 62, 65],
    { x0: 8, y0: 8, x1: 24, y1: 24 },
  );
  const res = segmentAndEnhanceRgba(scene, { mode: "enhance_only", strength: "crisp" });
  assert.equal(res.backgroundRemoved, false);
  assert.equal(res.data[3], 255);
  const centerIdx = (16 * 32 + 16) * 4;
  assert.equal(res.data[centerIdx + 3], 255);
  assert.notDeepEqual(
    [res.data[centerIdx], res.data[centerIdx + 1], res.data[centerIdx + 2]],
    [60, 62, 65],
  );
});

test("original mode returns exact unmodified pixel values", () => {
  const scene = makeRawScene(
    16,
    16,
    [120, 130, 140],
    [50, 60, 70],
    { x0: 4, y0: 4, x1: 12, y1: 12 },
  );
  const res = segmentAndEnhanceRgba(scene, { mode: "original" });
  assert.equal(res.backgroundRemoved, false);
  assert.deepEqual(res.data, scene.data);
});
