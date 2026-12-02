// Offline public-vs-private origin contract for payment provider URLs.
import assert from "node:assert/strict";
const env=new Map();
globalThis.Deno={env:{get:k=>env.get(k)}};
globalThis.fetch=async()=>{throw Error("Network prohibited")};
const {defaultWebhookUrl}=await import("../../supabase/functions/_shared/payment_edge.ts");
let count=0;
function check(fn){env.clear();fn();count++;}
const host="https://backend.gtr.example.com";
check(()=>{
  env.set("SUPABASE_URL","https://legacy-project.supabase.co");
  assert.equal(defaultWebhookUrl("paynow-webhook"),"https://legacy-project.supabase.co/functions/v1/paynow-webhook");
});
check(()=>{
  env.set("DIAL_PROJECT_ID","fixture-project");
  env.set("SUPABASE_URL","http://tenant-gtr-api:8080");
  env.set("SUPABASE_PUBLIC_URL",host);
  assert.equal(defaultWebhookUrl("paynow-webhook"),host+"/functions/v1/paynow-webhook");
  assert.equal(defaultWebhookUrl("contipay-webhook"),host+"/functions/v1/contipay-webhook");
});
check(()=>{
  env.set("DIAL_PROJECT_ID","fixture-project");
  env.set("SUPABASE_URL","http://tenant-gtr-api:8080");
  assert.throws(()=>defaultWebhookUrl("paynow-webhook"));
});
check(()=>{
  env.set("DIAL_PROJECT_ID","fixture-project");
  env.set("SUPABASE_URL","https://legacy-project.supabase.co");
  assert.throws(()=>defaultWebhookUrl("paynow-webhook"));
});
for(const value of [
  "http://tenant-gtr-api:8080","https://127.0.0.1","https://[::1]",
  "https://tenant-gtr-api","https://tenant-gtr-api.internal","https://tenant-gtr-api.local",
  "https://backend.gtr.example.com:8443","https://backend.gtr.example.com/path",
  "https://backend.gtr.example.com?wrong=1","https://backend.gtr.example.com/#wrong",
  "https://name:pw@backend.gtr.example.com","https://legacy-project.supabase.co",
]){
  check(()=>{
    env.set("DIAL_PROJECT_ID","fixture-project");
    env.set("SUPABASE_PUBLIC_URL",value);
    assert.throws(()=>defaultWebhookUrl("paynow-webhook"));
  });
}
check(()=>{
  env.set("SUPABASE_URL",host+"/");
  assert.equal(defaultWebhookUrl("contipay-webhook"),host+"/functions/v1/contipay-webhook");
  assert.throws(()=>defaultWebhookUrl("../other"));
});
console.log(JSON.stringify({status:"PASS",groups:count,scope:"URL construction only; no network, provider registration or production admission"}));
