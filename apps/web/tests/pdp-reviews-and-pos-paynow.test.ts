import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const WEB_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");

function readWeb(relPath: string): string {
  return fs.readFileSync(path.join(WEB_ROOT, relPath), "utf8");
}

test("PDP fitment uses the selected vehicle session and cleans review upload helper copy", () => {
  const pdp = readWeb("components/part-detail.tsx");
  assert.match(pdp, /loadCustomerVehicle\(\)/);
  assert.match(pdp, /gtr:selected-vehicle/);
  assert.match(pdp, /const activeFit: VehicleFit = selectedVehicle/);
  assert.match(pdp, /activeFit == null/);
  assert.match(pdp, /capture="environment"/);
  assert.match(pdp, /getUserMedia\(/);
  assert.match(pdp, /aria-label="Allowed photo formats"/);
  assert.match(pdp, /Upload photo/);
  assert.match(pdp, /Take photo/);
  assert.doesNotMatch(pdp, /not camera capture/i);
  assert.doesNotMatch(pdp, /Or manage all reviews from/i);
});

test("Web POS Paynow offers local guest checkout and auto-sent payment link with Paynow icon", () => {
  const dialogs = readWeb("components/pos/PosDialogs.tsx");
  assert.match(dialogs, /import \{ PaynowButton \} from "@\/components\/paynow-button"/);
  assert.match(dialogs, /paynow-badge\.png/);
  assert.match(dialogs, /Local checkout/);
  assert.match(dialogs, /Payment link/);
  assert.match(dialogs, /WhatsApp/);
  assert.match(dialogs, /SMS \/ Text/);
  assert.match(dialogs, /Email/);
  assert.match(dialogs, /Paynow · \$\{formatMoney\(due, currency\)\}/);
  assert.match(dialogs, /Send Paynow link · \$\{formatMoney\(due, currency\)\}/);
  assert.doesNotMatch(dialogs, /PAYNOW_METHODS/);

  // Ensure "Create payment page" is only rendered for ContiPay, not Paynow.
  const ctaBlock = dialogs.match(/choosing && \(mode === "ecocash" \|\| mode === "contipay"\)[\s\S]{0,500}Create payment page/);
  assert.ok(ctaBlock, "Create payment page should only remain on the ContiPay branch");

  const split = readWeb("components/pos/SplitPayment.tsx");
  assert.match(split, /import \{ PaynowButton \} from "@\/components\/paynow-button"/);
  assert.match(split, /<PaynowButton/);
  assert.doesNotMatch(split, /Create Paynow checkout/);
});
