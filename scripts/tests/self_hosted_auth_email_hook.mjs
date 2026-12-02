// Exact email-hook entrypoint with synthetic signature-verifier boundary.
// No real email, credential, network call, or provider acceptance.
import assert from "node:assert/strict";
import { registerHooks } from "node:module";
const env=new Map();
const sent=[];
const host="https://backend.gtr.example.com";
const privateApi="http://tenant-gtr-api:8080";
const fixtureSecret="synthetic-hook-secret";
let handler;
globalThis.Deno={env:{get:k=>env.get(k)},serve:fn=>{handler=fn;}};
globalThis.__gtrFixtureWebhook=class {
  constructor(key){this.key=key;}
  verify(raw,headers){
    if(this.key!==fixtureSecret || headers["webhook-signature"]!=="fixture-approved")
      throw Error("synthetic signature rejected");
    return JSON.parse(raw);
  }
};
globalThis.fetch=async(url,options)=>{
  assert.equal(url,"https://email.fixture.invalid/emails");
  assert.equal(options.method,"POST");
  sent.push(JSON.parse(options.body));
  return new Response('{"id":"fixture-message"}',{status:200});
};
const hooks=registerHooks({resolve(specifier,context,next){
  if(specifier==="jsr:@supabase/functions-js/edge-runtime.d.ts")
    return {url:"data:text/javascript,export%20%7B%7D",shortCircuit:true};
  if(specifier==="https://esm.sh/standardwebhooks@1.0.0?target=deno")
    return {url:"data:text/javascript,export%20const%20Webhook%3DglobalThis.__gtrFixtureWebhook",shortCircuit:true};
  if(/^(?:https:|jsr:|npm:)/.test(specifier))throw Error("Unexpected remote import");
  return next(specifier,context);
}});
await import("../../supabase/functions/auth-send-email-hook/index.ts");
const {publicProjectOrigin}=await import("../../supabase/functions/_shared/public_project_origin.ts");
let count=0;
function setup(){
  env.clear();sent.length=0;
  env.set("ENVIRONMENT","production");
  env.set("DIAL_PROJECT_ID","fixture-gtr");
  env.set("SUPABASE_URL",privateApi);
  env.set("SUPABASE_PUBLIC_URL",host);
  env.set("SEND_EMAIL_HOOK_SECRET",fixtureSecret);
  env.set("EMAIL_API_KEY","fixture-email-key");
  env.set("EMAIL_FROM","sender@fixture.invalid");
  env.set("EMAIL_API_BASE","https://email.fixture.invalid");
}
async function check(fn){setup();await fn();count++;}
function payload(action="recovery",pending=false){
  return {user:{email:"recipient@fixture.invalid",app_metadata:{gtr_signup_pending:pending}},email_data:{email_action_type:action,token:"123456",token_hash:"fixture-hash",redirect_to:"https://site.fixture.invalid/next?x=1&y=2"}};
}
async function call(body=payload(),signature="fixture-approved"){
  return handler(new Request(host+"/functions/v1/auth-send-email-hook",{method:"POST",body:JSON.stringify(body),headers:{"webhook-signature":signature}}));
}
await check(async()=>{
  assert.equal((await call()).status,200);assert.equal(sent.length,1);
  const link=sent[0].text.match(/https:\/\/\S+/)[0];
  const u=new URL(link);
  assert.equal(u.origin,host);assert.equal(u.pathname,"/auth/v1/verify");
  assert.equal(u.searchParams.get("token"),"fixture-hash");
  assert.equal(u.searchParams.get("type"),"recovery");
  assert.equal(u.searchParams.get("redirect_to"),"https://site.fixture.invalid/next?x=1&y=2");
  assert(!sent[0].text.includes(privateApi));
});
await check(async()=>{
  assert.equal((await call(payload(),"wrong-fixture")).status,401);
  assert.equal(sent.length,0);
});
await check(async()=>{
  env.delete("SEND_EMAIL_HOOK_SECRET");
  assert.equal((await call()).status,401);assert.equal(sent.length,0);
});
await check(async()=>{
  env.delete("SUPABASE_PUBLIC_URL");
  assert.equal((await call()).status,401);assert.equal(sent.length,0);
});
for(const origin of [privateApi,"https://tenant-gtr-api.internal","https://old.supabase.co","https://127.0.0.1","https://backend.gtr.example.com/path"]){
  await check(async()=>{
    env.set("SUPABASE_PUBLIC_URL",origin);
    assert.equal((await call()).status,401);assert.equal(sent.length,0);
  });
}
await check(async()=>{
  assert.equal((await call(payload("signup",true))).status,200);
  assert.equal(sent.length,1);assert(sent[0].text.includes("123456"));
  assert(!sent[0].text.includes("/auth/v1/verify"));
});
await check(async()=>{
  env.delete("DIAL_PROJECT_ID");env.delete("SUPABASE_PUBLIC_URL");
  env.set("SUPABASE_URL","https://legacy-project.supabase.co");
  assert.equal((await call()).status,200);assert(sent[0].text.includes("https://legacy-project.supabase.co/auth/v1/verify"));
});
await check(()=>{
  env.delete("DIAL_PROJECT_ID");env.delete("SUPABASE_PUBLIC_URL");env.delete("ENVIRONMENT");
  env.set("SUPABASE_URL","http://127.0.0.1:54321");
  assert.equal(publicProjectOrigin({allowLocalDevelopment:true}),"http://127.0.0.1:54321");
  assert.throws(()=>publicProjectOrigin());
  env.set("ENVIRONMENT","production");
  assert.throws(()=>publicProjectOrigin({allowLocalDevelopment:true}));
});
await check(()=>{
  env.set("ENVIRONMENT","development");env.set("SUPABASE_URL","http://kong:8000");
  env.delete("SUPABASE_PUBLIC_URL");
  assert.throws(()=>publicProjectOrigin({allowLocalDevelopment:true}));
});
hooks.deregister();
console.log(JSON.stringify({status:"PASS",groups:count,scope:"Exact email-hook handler, mocked signature-library boundary, actual email sender with synthetic fetch; no live provider or native Edge ingress"}));
