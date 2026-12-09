import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { APPROVED_SUPABASE_HOST, APPROVED_ISSUER, APPROVED_PROJECT_REF, validateWebEnvironment } from "./web-environment.mjs";

const jwt = (claims = {}, header = {alg:"HS256",typ:"JWT"}, signature = "B".repeat(43)) =>
  [Buffer.from(JSON.stringify(header)).toString("base64url"),
   Buffer.from(JSON.stringify({role:"anon",iss:APPROVED_ISSUER,project_ref:APPROVED_PROJECT_REF,aud:"authenticated",exp:4102444800,...claims})).toString("base64url"), signature].join(".");
const withKey = (key) => ({ NEXT_PUBLIC_SUPABASE_URL: `https://${APPROVED_SUPABASE_HOST}`,
  NEXT_PUBLIC_SUPABASE_ANON_KEY:key, GTR_PUBLIC_ANON_KEY_SHA256:createHash("sha256").update(key).digest("hex") });
const good = withKey(jwt());

test("missing production configuration fails closed", () => assert.equal(validateWebEnvironment({}).length, 2));
test("both hosted projects and unrelated endpoints are rejected", () => {
  for (const host of ["bicyjghgdnzlnjqxzoud.supabase.co","gylrgwqyuiwkyykardwc.supabase.co","other.example.com"])
    assert.ok(validateWebEnvironment({...good,NEXT_PUBLIC_SUPABASE_URL:"https://"+host}).length);
});
test("server, opaque and wrong-scope credentials cannot enter release build", () => {
  for (const key of ["sb_secret_test_only","sb_publishable_aaaaaaaaaaaaaaaaaaaaaaa",jwt({role:"service_role"}),jwt({iss:"https://other.example.com/auth/v1"}),jwt({project_ref:"other"}),jwt({aud:"other"}),jwt({}, {alg:"none",typ:"JWT"})])
    assert.ok(validateWebEnvironment(withKey(key)).length);
});
test("matching public fingerprint and scoped legacy key are mandatory", () => {
  assert.deepEqual(validateWebEnvironment(good),[]);
  assert.ok(validateWebEnvironment({...good,GTR_PUBLIC_ANON_KEY_SHA256:""}).length);
  assert.ok(validateWebEnvironment({...good,GTR_PUBLIC_ANON_KEY_SHA256:"0".repeat(64)}).length);
});
test("only exact HTTPS origin is accepted", () => {
  for (const url of [`http://${APPROVED_SUPABASE_HOST}`,`https://${APPROVED_SUPABASE_HOST}.attacker.invalid`,`https://user@${APPROVED_SUPABASE_HOST}`,`https://${APPROVED_SUPABASE_HOST}/extra`,`https://${APPROVED_SUPABASE_HOST}:443`,`https://${APPROVED_SUPABASE_HOST}/?x=1`])
    assert.ok(validateWebEnvironment({...good,NEXT_PUBLIC_SUPABASE_URL:url}).length,url);
  assert.deepEqual(validateWebEnvironment({...good,NEXT_PUBLIC_SUPABASE_URL:good.NEXT_PUBLIC_SUPABASE_URL+"/"}),[]);
});
test("malformed and expired keys fail closed", () => {
  for (const key of ["",jwt({exp:1}),jwt({exp:null}),jwt({exp:"4102444800"}),jwt({exp:true}),jwt({exp:undefined}),jwt({},undefined,"bad")])
    assert.ok(validateWebEnvironment(withKey(key)).length);
});
test("known compile fixture is refused outside explicit CI", () => {
  const fixture = withKey(jwt({},undefined,"A".repeat(43)));
  assert.ok(validateWebEnvironment(fixture).length);
  assert.ok(validateWebEnvironment({...fixture,GTR_COMPILE_FIXTURE_ONLY:"1"}).length);
  assert.deepEqual(validateWebEnvironment({...fixture,GTR_COMPILE_FIXTURE_ONLY:"1",GITHUB_ACTIONS:"true"}),[]);
  assert.ok(validateWebEnvironment({...fixture,GTR_COMPILE_FIXTURE_ONLY:"1",GITHUB_ACTIONS:"true",VERCEL:"1"}).length);
});

test("Vercel production accepts only canonical main source metadata", () => {
  const source = {...good, VERCEL_ENV:"production", VERCEL_GIT_COMMIT_REF:"main",
    VERCEL_GIT_COMMIT_SHA:"a".repeat(40), VERCEL_GIT_REPO_ID:"1308612796"};
  assert.deepEqual(validateWebEnvironment(source), []);
  for (const delta of [{VERCEL_GIT_COMMIT_REF:"cursor/erp-cursor-setup-ad25"},
      {VERCEL_GIT_COMMIT_REF:""}, {VERCEL_GIT_COMMIT_SHA:"short"}, {VERCEL_GIT_REPO_ID:"other"}])
    assert.ok(validateWebEnvironment({...source,...delta}).length);
  assert.deepEqual(validateWebEnvironment({...source,VERCEL_ENV:"preview",VERCEL_GIT_COMMIT_REF:"feature"}), []);
});
