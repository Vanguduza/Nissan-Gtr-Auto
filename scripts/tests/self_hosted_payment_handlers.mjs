// Offline entrypoint-level regression suite. Never uses real credentials or services.
// Run: node --experimental-strip-types scripts/tests/self_hosted_payment_handlers.mjs
import assert from "node:assert/strict";
import {createHash, createHmac} from "node:crypto";
import {registerHooks} from "node:module";

const target = "https://backend.fixture.invalid";
const service = "synthetic-fixture-service-key";
const secret = "fixture-only-callback-secret";
const env = new Map();
const calls = [];
const handlers = new Map();
let active = "";
let rpcFailure = false;
globalThis.Deno = {env:{get:k=>env.get(k)},serve:fn=>{handlers.set(active,fn);}};
globalThis.__gtrFixtureClient = (url,key)=>{
  assert.equal(url,target,"callback must select the configured self-hosted origin");
  assert.equal(key,service,"callback must select the configured project credential");
  return {rpc:async(name,args)=>{
    calls.push({name,args});
    return rpcFailure ? {data:null,error:{message:"fixture RPC rejected"}} : {data:"fixture-result",error:null};
  }};
};
globalThis.fetch = async()=>{throw Error("Network disabled in handler fixture")};
const hooks=registerHooks({
  resolve(specifier, context, nextResolve) {
    if(specifier==="jsr:@supabase/functions-js/edge-runtime.d.ts")
      return {url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};
    if(specifier==="npm:@supabase/supabase-js@2")
      return {url:"data:text/javascript,export%20const%20createClient%3DglobalThis.__gtrFixtureClient",shortCircuit:true};
    if(specifier.startsWith("npm:")||specifier.startsWith("jsr:")||specifier.startsWith("https:"))
      throw Error("Unexpected remote module in offline fixture");
    return nextResolve(specifier,context);
  }
});
for(const name of ["paynow","ecocash","contipay"]){
  active=name;
  await import("../../supabase/functions/"+name+"-webhook/index.ts");
  assert.equal(typeof handlers.get(name),"function");
}
const cases=[];
async function check(name, fn){
  calls.length=0;env.clear();rpcFailure=false;
  env.set("SUPABASE_URL",target);env.set("SUPABASE_SERVICE_ROLE_KEY",service);env.set("ENVIRONMENT","production");
  await fn();cases.push(name);
}
const digest=body=>createHash("sha256").update(body).digest("hex");
const request=(provider,raw,headers={})=>new Request(target+"/functions/v1/"+provider+"-webhook",{method:"POST",body:raw,headers});
async function invoke(provider,raw,headers={}){
  return await handlers.get(provider)(request(provider,raw,headers));
}
function paynow(fields){
  const hash=createHash("sha512").update(fields.map(([,v])=>v).join("")+secret).digest("hex").toUpperCase();
  return new URLSearchParams([...fields,["hash",hash]]).toString();
}
const payBody=(status,reference="fixture-payment")=>paynow([["reference",reference],["amount","12.34"],["status",status],["paynowreference","provider-fixture"]]);
const ecoBody=(status,ref="fixture-payment")=>JSON.stringify({sourceReference:ref,transactionStatus:status,ecocashReference:"provider-fixture"});
const contiBody=(status,ref="fixture-payment")=>JSON.stringify({external_ref:ref,status,provider_ref:"provider-fixture"});
function configure(provider){
  if(provider==="paynow")env.set("PAYNOW_INTEGRATION_KEY",secret);
  if(provider==="ecocash")env.set("ECOCASH_WEBHOOK_SECRET",secret);
  if(provider==="contipay"){
    env.set("CONTIPAY_WEBHOOK_HMAC_SECRET",secret);
    env.set("CONTIPAY_WEBHOOK_CONTRACT","hmac-sha256-raw-body-v1");
    env.set("CONTIPAY_WEBHOOK_SIGNATURE_HEADER","x-fixture-signature");
  }
}
function headers(provider,raw){
  if(provider==="paynow")return {"content-type":"application/x-www-form-urlencoded"};
  if(provider==="ecocash")return {"content-type":"application/json","x-ecocash-signature":secret};
  return {"content-type":"application/json","x-fixture-signature":"sha256="+createHmac("sha256",secret).update(raw).digest("hex")};
}
function assertCall(provider,raw,success){
  assert.equal(calls.length,1);
  assert.equal(calls[0].name,"mark_"+provider+"_settled");
  const a=calls[0].args;
  assert.equal(a.p_external_ref,"fixture-payment");
  assert.equal(a.p_payload_hash,digest(raw));
  assert.equal(a.p_provider_ref,"provider-fixture");
  assert.equal(a.p_success,success);
}
const bodies={paynow:payBody,ecocash:ecoBody,contipay:contiBody};
for(const provider of Object.keys(bodies)){
  const body=bodies[provider];
  await check(provider+" missing production credential fails before RPC",async()=>{
    env.set(provider.toUpperCase()+"_ALLOW_UNVERIFIED_LOCAL","1");
    const raw=body("Paid");
    const res=await invoke(provider,raw,headers(provider,raw));
    assert([401,503].includes(res.status));assert.equal(calls.length,0);
  });
  await check(provider+" invalid authentication fails before RPC",async()=>{
    configure(provider);let raw=body("Paid");
    const h=headers(provider,raw);
    if(provider==="paynow")raw=raw.replace("12.34","99.00");
    else if(provider==="ecocash")h["x-ecocash-signature"]="wrong";
    else h["x-fixture-signature"]="sha256="+"0".repeat(64);
    assert.equal((await invoke(provider,raw,h)).status,401);assert.equal(calls.length,0);
  });
  await check(provider+" valid callback selects exact target and settlement RPC",async()=>{
    configure(provider);const raw=body("Paid");
    assert.equal((await invoke(provider,raw,headers(provider,raw))).status,200);assertCall(provider,raw,true);
  });
  await check(provider+" missing external reference rejected before RPC",async()=>{
    configure(provider);const raw=body("Paid","");
    assert([400,422].includes((await invoke(provider,raw,headers(provider,raw))).status));assert.equal(calls.length,0);
  });
  await check(provider+" duplicate request preserves idempotency identity",async()=>{
    configure(provider);const raw=body("Paid");const h=headers(provider,raw);
    assert.equal((await invoke(provider,raw,h)).status,200);
    assert.equal((await invoke(provider,raw,h)).status,200);
    assert.equal(calls.length,2);assert.deepEqual(calls[0],calls[1]);
    // This proves stable RPC identity only, not database duplicate prevention.
  });
  await check(provider+" RPC rejection not reported as success",async()=>{
    configure(provider);rpcFailure=true;const raw=body("Paid");
    assert.equal((await invoke(provider,raw,headers(provider,raw))).status,400);
    assertCall(provider,raw,true);
  });
}
await check("Paynow nonterminal/unpaid statuses do not invoke settlement",async()=>{
  configure("paynow");
  for(const status of ["Created","Sent","unpaid","unsuccessful","Pending"]){
    const raw=payBody(status);
    const res=await invoke("paynow",raw,headers("paynow",raw));assert.equal(res.status,200);
    assert.equal((await res.json()).ignored,true);
  }
  assert.equal(calls.length,0);
});
await check("Paynow cancellation reports failed settlement",async()=>{
  configure("paynow");const raw=payBody("Cancelled");assert.equal((await invoke("paynow",raw,headers("paynow",raw))).status,200);assertCall("paynow",raw,false);
});
for(const provider of ["ecocash","contipay"]){
  for(const status of ["unpaid","unsuccessful","pending"]){
    await check(provider+" "+status+" never produces a success settlement",async()=>{
      configure(provider);const raw=bodies[provider](status);
      assert.equal((await invoke(provider,raw,headers(provider,raw))).status,200);assertCall(provider,raw,false);
    });
  }
}
await check("ContiPay missing merchant contract fails closed",async()=>{
  configure("contipay");env.delete("CONTIPAY_WEBHOOK_CONTRACT");
  const raw=contiBody("Paid");
  assert.equal((await invoke("contipay",raw,headers("contipay",raw))).status,503);assert.equal(calls.length,0);
});
await check("ContiPay signature is bound to raw body",async()=>{
  configure("contipay");const raw=contiBody("Paid");const h=headers("contipay",raw);
  assert.equal((await invoke("contipay",raw+" ",h)).status,401);assert.equal(calls.length,0);
});
await check("EcoCash malformed authenticated JSON does not reach RPC",async()=>{
  configure("ecocash");const raw="{";
  assert.equal((await invoke("ecocash",raw,headers("ecocash",raw))).status,422);assert.equal(calls.length,0);
});
hooks.deregister();
console.log(JSON.stringify({status:"PASS",count:cases.length,cases,scope:"Exact reviewed payment callback entrypoints under Node Request/Response/WebCrypto and Deno.serve shim; isolated synthetic client RPC recording; no DB, provider, native Edge gateway or production admission test"}));
