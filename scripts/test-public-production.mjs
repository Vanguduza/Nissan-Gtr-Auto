import assert from "node:assert/strict";
import { test } from "node:test";
import { createHash } from "node:crypto";
import { APPROVED_ISSUER, APPROVED_PROJECT_REF } from "./web-environment.mjs";
import { checkPublicProduction } from "./check-public-production.mjs";

const key = [Buffer.from(JSON.stringify({alg:"HS256",typ:"JWT"})).toString("base64url"), Buffer.from(JSON.stringify({role:"anon",iss:APPROVED_ISSUER,project_ref:APPROVED_PROJECT_REF,aud:"authenticated",exp:4102444800})).toString("base64url"), "B".repeat(43)].join(".");
const env = { NEXT_PUBLIC_SUPABASE_URL: "https://api.nissangtrauto.co.zw", NEXT_PUBLIC_SUPABASE_ANON_KEY: key, GTR_PUBLIC_ANON_KEY_SHA256: createHash("sha256").update(key).digest("hex") };
function fixture(host = "api.nissangtrauto.co.zw", google = true) {
  return async (url) => {
    const path = new URL(url).pathname;
    if (path === "/") return new Response('<script src="/_next/static/main.js"></script>', { headers: { "strict-transport-security": "max-age=31536000" } });
    if (path.startsWith("/_next/")) return new Response(`const project="https://${host}";`);
    if (path === "/staff") return new Response(null, { status: 307, headers: { location: "/login?next=%2Fstaff" } });
    if (path.endsWith("/settings")) return Response.json({ external: { google } });
    return Response.json({ healthy: true });
  };
}
test("public runtime receipt does not claim business acceptance", async () => {
  const r = await checkPublicProduction(env, fixture());
  assert.ok(r.checks.every((c) => c.passed));
  assert.equal(r.native_business_acceptance, "NOT_ESTABLISHED");
  assert.ok(!JSON.stringify(r).includes(env.NEXT_PUBLIC_SUPABASE_ANON_KEY));
});
test("retired served backend and disabled Google are failed observations", async () => {
  const r = await checkPublicProduction(env, fixture("gylrgwqyuiwkyykardwc.supabase.co", false));
  assert.equal(r.checks.find((c) => c.name === "served_backend_binding").passed, false);
  assert.equal(r.checks.find((c) => c.name === "customer_google_provider").passed, false);
});
test("missing credentials stop before any remote request", async () => {
  const r = await checkPublicProduction({}, () => { throw new Error("must not request"); });
  assert.equal(r.checks.length, 1);
  assert.equal(r.checks[0].passed, false);
});

test("former hosted backend fails public served-binding check", async () => {
  const r = await checkPublicProduction(env, fixture("bicyjghgdnzlnjqxzoud.supabase.co"));
  assert.equal(r.checks.find(c => c.name === "served_backend_binding").passed, false);
});
