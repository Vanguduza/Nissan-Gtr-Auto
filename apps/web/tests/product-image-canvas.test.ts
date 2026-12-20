import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readCss(relPath: string): string {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), "utf8");
}

function ruleBody(css: string, selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const match = css.match(new RegExp(`(?:^|[}\\n])\\s*${escaped}\\s*\\{([^}]*)\\}`));
  assert.ok(match, `Expected CSS rule for ${selector}`);
  return match[1];
}

test("PDP hero and gallery thumbnails use a pure white canvas without grey pillarboxes", () => {
  const css = readCss("app/(storefront)/parts/[oem]/pdp.module.css");
  const photoHero = ruleBody(css, ".photoHero");
  assert.match(photoHero, /background:\s*#fff\b/i);
  assert.doesNotMatch(photoHero, /var\(--gtr-mist|#f4f5f7/i);

  const photoThumb = ruleBody(css, ".photoThumb");
  assert.match(photoThumb, /object-fit:\s*contain\b/i);
  assert.match(photoThumb, /background:\s*#fff\b/i);

  const photoDialog = ruleBody(css, ".photoDialog");
  assert.match(photoDialog, /background:\s*#fff\b/i);

  const zoomImg = ruleBody(css, ".zoomArea img");
  assert.match(zoomImg, /background:\s*#fff\b/i);
});

test("storefront product cards and quick-view media use white canvas while noPhoto keeps placeholder gradient", () => {
  const css = readCss("components/product-rail.module.css");
  const thumb = ruleBody(css, ".thumb");
  assert.match(thumb, /background:\s*#fff\b/i);
  assert.doesNotMatch(thumb, /linear-gradient|var\(--gtr-mist/i);

  const dialogMedia = ruleBody(css, ".dialogMedia");
  assert.match(dialogMedia, /background:\s*#fff\b/i);
  assert.doesNotMatch(dialogMedia, /#f3f4f6/i);

  const imgRule = ruleBody(css, ".thumb img,.dialogMedia img");
  assert.match(imgRule, /background:\s*#fff\b/i);

  const noPhoto = ruleBody(css, ".noPhoto");
  assert.match(noPhoto, /linear-gradient\(/i);
  assert.match(noPhoto, /var\(--gtr-mist\)/i);
});

test("POS part image and CRM product page thumbnail frames use a pure white canvas", () => {
  const posCss = readCss("components/pos/pos.module.css");
  const partImage = ruleBody(posCss, ".partImage");
  assert.match(partImage, /background:\s*var\(--gtr-color-brand-white\)/i);
  assert.doesNotMatch(partImage, /--gtr-color-neutral-canvas/i);

  const crmCss = readCss("components/staff-product-pages-panel.module.css");
  const thumbWrap = ruleBody(crmCss, ".thumbWrap");
  assert.match(thumbWrap, /background:\s*#fff\b/i);
  const crmThumb = ruleBody(crmCss, ".thumb");
  assert.match(crmThumb, /object-fit:\s*contain\b/i);
});
