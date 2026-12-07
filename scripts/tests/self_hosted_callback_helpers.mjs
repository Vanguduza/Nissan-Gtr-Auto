import assert from "node:assert/strict";
import { createHash, createHmac } from "node:crypto";
const env = new Map();
globalThis.Deno = {env:{get:name=>env.get(name)}};
globalThis.fetch = async()=>{throw Error("Network disabled in callback fixture")};
const p = await import("../../supabase/functions/_shared/payment_edge.ts");
const w = await import("../../supabase/functions/whatsapp-webhook/meta_auth.ts");
const cases = [];
async function check(name, fn) {
  await fn(); cases.push(name);
}
const fixture = "synthetic-test-only-secret-not-a-provider-credential";
await check("Paynow correct signed form", async()=>{
  const raw="reference=fixture-1&amount=10.00&status=Paid";
  const hash=createHash("sha512").update("fixture-110.00Paid"+fixture).digest("hex").toUpperCase();
  assert.equal((await p.verifyPaynowMessageHash(raw+"&hash="+hash,fixture)).ok,true);
  assert.equal((await p.verifyPaynowMessageHash(raw.replace("10.00","20.00")+"&hash="+hash,fixture)).ok,false);
  assert.equal((await p.verifyPaynowMessageHash(raw,fixture)).ok,false);
  assert.equal((await p.verifyPaynowMessageHash(raw+"&hash="+hash,"wrong-fixture")).ok,false);
});
await check("Paynow exact success states",()=> {
  for(const s of ["Paid","Awaiting Delivery","Delivered"]) assert(p.isPaynowSuccessStatus(s));
  for(const s of ["unpaid","not paid","cancelled","refunded","disputed","pending",""]) assert(!p.isPaynowSuccessStatus(s));
});
await check("EcoCash exact success states",()=>{
  for(const s of ["paid","success","successful","completed","approved","00"]) assert(p.isEcocashSuccessStatus(s));
  for(const s of ["unpaid","unsuccessful","not paid","payment_failed","pending","not_ok",""]) assert(!p.isEcocashSuccessStatus(s));
});
await check("ContiPay HMAC byte fidelity",async()=>{
  const raw='{"reference":"fixture","amount":10}';
  const expected=createHmac("sha256",fixture).update(raw).digest("hex");
  assert.equal(await p.contipayHmacSha256Hex(raw,fixture),expected);
  assert.notEqual(await p.contipayHmacSha256Hex(raw+" ",fixture),expected);
  assert.notEqual(await p.contipayHmacSha256Hex(raw,"wrong-fixture"),expected);
  assert(!p.timingSafeEqualStr(expected,expected+"0"));
});
await check("Meta challenge exact token and missing secret",async()=>{
  const url=new URL("https://fixture.invalid/webhook?hub.mode=subscribe&hub.verify_token=fixture&hub.challenge=1234");
  const valid=w.handleVerifyGet(url,"fixture"); assert.equal(valid.status,200);
  assert.equal(await valid.text(),"1234");
  assert.equal(w.handleVerifyGet(url,"wrong").status,403);
  assert.equal(w.handleVerifyGet(url,undefined).status,503);
});
await check("Meta signature valid and tampered",async()=>{
  const raw='{"object":"whatsapp_business_account","entry":[]}';
  const sig="sha256="+createHmac("sha256",fixture).update(raw).digest("hex");
  assert(await w.verifyMetaSignature(raw,sig,fixture));
  assert(!await w.verifyMetaSignature(raw+" ",sig,fixture));
  assert(!await w.verifyMetaSignature(raw,sig,"wrong-fixture"));
  assert(!await w.verifyMetaSignature(raw,null,fixture));
});
await check("Development flags refused for nonlocal self-hosted HTTPS",()=>{
  env.set("SUPABASE_URL","https://backend.fixture.invalid");
  for(const name of ["CONTIPAY","ECOCASH","PAYNOW","WHATSAPP","WORKER"]) {
    const flag=name+"_ALLOW_UNVERIFIED_LOCAL";
    env.set(flag,"1");
    assert(!p.isLocalUnverifiedAllowed(flag));
  }
  assert(!w.allowWhatsAppUnverifiedLocal());
});
await check("Production local gateway also refuses development flags",()=>{
  env.set("SUPABASE_URL","http://kong:8000");
  env.set("ENVIRONMENT","production");
  assert(!p.isLocalUnverifiedAllowed("PAYNOW_ALLOW_UNVERIFIED_LOCAL"));
  assert(!w.allowWhatsAppUnverifiedLocal());
});
await check("Unknown CORS origin not reflected",()=>{
  const req=new Request("https://fixture.invalid",{headers:{Origin:"https://untrusted.invalid"}});
  assert.notEqual(p.corsHeaders(req)["Access-Control-Allow-Origin"],"https://untrusted.invalid");
});
console.log(JSON.stringify({status:"PASS",count:cases.length,cases,network:"disabled by fixture",scope:"exact canonical helpers; Node WebCrypto and Deno.env shim only; no deployed handler, database or provider call"}));
