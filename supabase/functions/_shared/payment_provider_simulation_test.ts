import { assertEquals, assert } from "jsr:@std/assert@1";
import { handle as paynowStart } from "../paynow-initiate/handler.ts";
import { handle as paynowHook } from "../paynow-webhook/handler.ts";
import { handle as ecocashStart } from "../ecocash-initiate/handler.ts";
import { handle as ecocashHook } from "../ecocash-webhook/handler.ts";
import { handle as contipayStart } from "../contipay-initiate/handler.ts";
import { handle as contipayHook } from "../contipay-webhook/handler.ts";

const FIXTURE = "00000000-0000-4000-8000-000000000123";
const REF = "GTR-SIMULATED-123";
const KEY = "fixture-paynow-key-not-live";
const ZIG_KEY = "fixture-zig-paynow-key-not-live";
const HMAC = "fixture-contipay-callback-key-not-live";
const ECO_SECRET = "fixture-ecocash-callback-not-live";
const ANON = "fixture-anon-key";
const ROLE = "fixture-service-role";
const BEARER = "Bearer fixture-customer-token";
const POLL = "https://www.paynow.co.zw/Interface/CheckPayment/?guid=fixture";
const RELAY_BASE = "http://10.78.0.2:8443";
const RELAY_SECRET = "fixture-relay-secret-not-live";
const env: Record<string,string> = {
  SUPABASE_URL:"http://127.0.0.1:54321",
  SUPABASE_PUBLIC_URL:"https://api.nissangtrauto.co.zw",
  SUPABASE_ANON_KEY:ANON,
  SUPABASE_SERVICE_ROLE_KEY:ROLE,
  ENVIRONMENT:"test",
  WORKER_SHARED_SECRET:"fixture-worker-key-not-live",
  PAYNOW_USD_INTEGRATION_ID:"fixture-integration-id",
  PAYNOW_USD_INTEGRATION_KEY:KEY,
  PAYNOW_ZIG_INTEGRATION_ID:"fixture-zig-integration-id",
  PAYNOW_ZIG_INTEGRATION_KEY:ZIG_KEY,
  PAYNOW_ALLOW_UNVERIFIED_LOCAL:"0",
  GUEST_PAYNOW_ENABLED:"1",
  ECOCASH_API_KEY:"fixture-ecocash-api-key",
  ECOCASH_ENVIRONMENT:"sandbox",
  ECOCASH_API_BASE_URL:"https://ecocash-fixture.invalid",
  ECOCASH_AUTH_HEADER:"x-api-key",
  ECOCASH_C2B_PATH_SANDBOX:"/api/v2/payment/instant/c2b/sandbox",
  ECOCASH_ALLOW_UNVERIFIED_LOCAL:"0",
  ECOCASH_WEBHOOK_SECRET:ECO_SECRET,
  CONTIPAY_API_KEY:"fixture-contipay-key",
  CONTIPAY_API_SECRET:"fixture-contipay-api-secret",
  CONTIPAY_MERCHANT_ID:"12345",
  CONTIPAY_MODE:"uat",
  CONTIPAY_API_BASE_URL:"https://contipay-fixture.invalid",
  CONTIPAY_WEBHOOK_CONTRACT:"hmac-sha256-raw-body-v1",
  CONTIPAY_WEBHOOK_SIGNATURE_HEADER:"x-fixture-signature",
  CONTIPAY_WEBHOOK_HMAC_SECRET:HMAC,
  CONTIPAY_ALLOW_UNVERIFIED_LOCAL:"0",
};
const json=(data:unknown,status=200)=>new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json"}});
const hex=(data:ArrayBuffer)=>Array.from(new Uint8Array(data),b=>b.toString(16).padStart(2,"0")).join("");
async function paynowSignature(values:string[],key=KEY){
  return hex(await crypto.subtle.digest("SHA-512",new TextEncoder().encode(values.join("")+key))).toUpperCase();
}
async function paynowForm(entries:Record<string,string>,key=KEY){
  const p=new URLSearchParams(entries);
  p.set("hash",await paynowSignature(Object.values(entries),key));
  return p.toString();
}
async function contipaySignature(body:string){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(HMAC),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(body)));
}

type Call={name:string,body:Record<string,unknown>,authorization:string|null};
type Fixture={calls:Call[],providerCalls:string[],lastInitiateFields:Record<string,string>|null,pollStatus:string,pollRef:string,pollAmount:string,pollFail:boolean,providerFail:boolean,providerRejected:boolean,rejectTestModeAuthemail:boolean,badHash:boolean,dbAmount:number,settlementCurrency:"USD"|"ZIG"|null,settlementAmount:number|null,session:Record<string,unknown>|null,guest:boolean,cancelState:"cancelled"|"provider_check_required"|"paid"};
async function withFixture(test:(f:Fixture)=>Promise<void>){
  const extraKeys=["PAYNOW_RELAY_BASE_URL","PAYNOW_RELAY_SECRET","PAYNOW_MOBILE_EXPRESS_USD_ENABLED","PAYNOW_MOBILE_EXPRESS_ZIG_ENABLED","PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED"];
  const restore=new Map([...Object.keys(env),...extraKeys].map(k=>[k,Deno.env.get(k)]));
  for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
  for(const k of extraKeys)Deno.env.delete(k);
  const realFetch=globalThis.fetch;
  const f:Fixture={calls:[],providerCalls:[],lastInitiateFields:null,pollStatus:"Paid",pollRef:REF,pollAmount:"40.00",pollFail:false,providerFail:false,providerRejected:false,rejectTestModeAuthemail:false,badHash:false,dbAmount:40,settlementCurrency:null,settlementAmount:null,session:null,guest:false,cancelState:"provider_check_required"};
  globalThis.fetch=async (input:RequestInfo|URL,init?:RequestInit)=>{
    const req=new Request(input,init);
    const url=new URL(req.url);
    if(url.origin===env.SUPABASE_URL){
      assert(req.headers.get("apikey")===ANON || req.headers.get("apikey")===ROLE,"unexpected mock DB key");
      if(url.pathname.startsWith("/rest/v1/rpc/")){
        const name=url.pathname.split("/").pop()!;
        const body=await req.json();
        const auth=req.headers.get("authorization");
        f.calls.push({name,body,authorization:auth});
        if(name==="claim_guest_paynow_checkout"){
          assertEquals(auth,"Bearer "+ROLE);
          assertEquals(body.p_request_id,FIXTURE);
          if(body.p_token!=="a".repeat(64))return json({message:"Guest order unavailable"},400);
          f.guest=true;return json({state:"claimed",intent_id:FIXTURE});
        }
        if(name.startsWith("create_customer_")){
          assertEquals(auth,BEARER); assertEquals(body.p_sales_invoice_id,FIXTURE);
          return json(FIXTURE);
        }
        if(name==="create_pos_paynow_intent"){
          assertEquals(auth,BEARER); assertEquals(body.p_order_id,FIXTURE);
          return json(FIXTURE);
        }
        if(name==="create_pos_split_paynow_intent"){
          assertEquals(auth,BEARER); assertEquals(body.p_leg_id,FIXTURE);
          return json(FIXTURE);
        }
        if(name==="cancel_customer_commerce_order"){
          assertEquals(auth,BEARER); assertEquals(body.p_order_id,FIXTURE);
          if(f.cancelState==="cancelled") return json({ok:true,state:"cancelled",order_id:FIXTURE});
          if(f.cancelState==="paid") return json({ok:false,state:"paid",order_id:FIXTURE});
          return json({ok:false,state:"provider_check_required",order_id:FIXTURE});
        }
        if(name.startsWith("mark_")&&name.endsWith("_settled")){
          assertEquals(auth,"Bearer "+ROLE);
          assertEquals(body.p_external_ref,REF);
          assertEquals(body.p_allocations,null);
          assert(typeof body.p_payload_hash==="string"&&body.p_payload_hash.length===64);
          if(body.p_success===false) f.cancelState="cancelled";
          return json(FIXTURE);
        }
        throw Error("Unexpected RPC "+name);
      }
      if(url.pathname==="/rest/v1/paynow_provider_sessions"){
        assertEquals(req.headers.get("apikey"),ROLE);
        if(req.method==="POST"){
          const row=await req.json();
          if(f.session) return json([]);
          f.session={...row};return json([{intent_id:FIXTURE}]);
        }
        if(req.method==="PATCH"){
          const row=await req.json();
          f.session={...(f.session??{intent_id:FIXTURE,state:"ready",currency:f.settlementCurrency??"USD",amount:f.settlementAmount??f.dbAmount,poll_url:POLL,provider_ref:null,checkout_url:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture"}),...row};
          return url.searchParams.has("select")?json([{intent_id:FIXTURE}]):new Response(null,{status:204});
        }
        assertEquals(req.method,"GET");
        return json([f.session??{intent_id:FIXTURE,state:"ready",currency:f.settlementCurrency??"USD",amount:f.settlementAmount??f.dbAmount,poll_url:POLL,provider_ref:null,checkout_url:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture"}]);
      }
      if(/^\/rest\/v1\/(paynow|ecocash|contipay)_payment_intents$/.test(url.pathname)){
        if(req.method==="PATCH")return new Response(null,{status:204});
        assertEquals(req.method,"GET");
        return json([{id:FIXTURE,external_ref:REF,amount:f.dbAmount,currency:"USD",settlement_currency:f.settlementCurrency,settlement_amount:f.settlementAmount,status:"pending",payer_msisdn:"263770000001",metadata:{}}]);
      }
      throw Error("Unexpected database request");
    }
    f.providerCalls.push(url.hostname+url.pathname);
    if(url.origin===RELAY_BASE){
      assertEquals(req.headers.get("x-paynow-relay-secret"),RELAY_SECRET);
    }
    if(url.href==="https://www.paynow.co.zw/interface/initiatetransaction" || url.href===`${RELAY_BASE}/interface/initiatetransaction`){
      assertEquals(req.method,"POST");const p=new URLSearchParams(await req.text());
      f.lastInitiateFields=Object.fromEntries(p.entries());
      const signature=p.get("hash");p.delete("hash");
      const zig=f.settlementCurrency==="ZIG";
      assertEquals(signature,await paynowSignature([...p.values()],zig?ZIG_KEY:KEY));
      assertEquals(p.get("id"),zig?env.PAYNOW_ZIG_INTEGRATION_ID:env.PAYNOW_USD_INTEGRATION_ID);
      assertEquals(p.get("reference"),REF);assertEquals(p.get("amount"),(f.settlementAmount??40).toFixed(2));
      assertEquals(p.get("resulturl"),env.SUPABASE_PUBLIC_URL+"/functions/v1/paynow-webhook");
      if(f.guest)assertEquals(p.get("returnurl"),"https://www.nissangtrauto.co.zw/cart");
      if(f.providerFail)return new Response("status=Error&error=fixture", {status:503});
      if(f.rejectTestModeAuthemail && p.get("authemail")){
        return new Response("status=Error&error=The+integration+ID+is+in+test+mode%2C+so+if+authemail+is+specified+then+it+must+match+the+merchants+registered+email+address+(merchant%40example.com)", {status:200});
      }
      if(f.providerRejected)return new Response("status=Error&error=fixture", {status:200});
      const raw=await paynowForm({Status:"Ok",BrowserUrl:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture",PollUrl:POLL},zig?ZIG_KEY:KEY);
      return new Response(f.badHash?raw.replace("Status=Ok","Status=Bad"):raw);
    }
    if(url.href==="https://www.paynow.co.zw/interface/remotetransaction" || url.href===`${RELAY_BASE}/interface/remotetransaction`){
      assertEquals(req.method,"POST");const p=new URLSearchParams(await req.text());
      f.lastInitiateFields=Object.fromEntries(p.entries());
      const signature=p.get("hash");p.delete("hash");
      const zig=f.settlementCurrency==="ZIG";
      assertEquals(signature,await paynowSignature([...p.values()],zig?ZIG_KEY:KEY));
      assertEquals(p.get("id"),zig?Deno.env.get("PAYNOW_ZIG_INTEGRATION_ID"):Deno.env.get("PAYNOW_USD_INTEGRATION_ID"));
      assertEquals(p.get("reference"),REF);assertEquals(p.get("amount"),(f.settlementAmount??40).toFixed(2));
      assertEquals(p.get("resulturl"),env.SUPABASE_PUBLIC_URL+"/functions/v1/paynow-webhook");
      assertEquals(p.get("merchanttrace"),FIXTURE.replace(/-/g,""));
      if(f.providerFail)return new Response("Status=Error&Error=fixture", {status:503});
      if(f.providerRejected)return new Response("Status=Error&Error=Insufficient+balance", {status:200});
      const raw=await paynowForm({Status:"Ok",PollUrl:POLL,Instructions:"Dial *151# or approve USSD prompt on handset"},zig?ZIG_KEY:KEY);
      return new Response(f.badHash?raw.replace("Status=Ok","Status=Bad"):raw);
    }
    if(url.href===POLL || url.href===`${RELAY_BASE}/Interface/CheckPayment/?guid=fixture`){
      assertEquals(req.method,"POST");
      if(f.pollFail)return new Response("fixture unavailable",{status:503});
      return new Response(await paynowForm({reference:f.pollRef,paynowreference:"fixture-provider",amount:f.pollAmount,status:f.pollStatus,pollurl:POLL},f.settlementCurrency==="ZIG"?ZIG_KEY:KEY));
    }
    if(url.origin===env.ECOCASH_API_BASE_URL){
      assertEquals(req.headers.get("x-api-key"),env.ECOCASH_API_KEY);
      assertEquals(url.pathname,env.ECOCASH_C2B_PATH_SANDBOX);
      assertEquals(req.method,"POST");const body=await req.json();
      assertEquals(body.sourceReference,REF);assertEquals(body.amount,40);
      assertEquals(body.customerEcocashPhoneNumber,"263770000001");
      return f.providerFail?json({error:"fixture"},503):json({transactionStatus:"PENDING_CUSTOMER",transactionReference:"fixture-ecocash"});
    }
    if(url.origin===env.CONTIPAY_API_BASE_URL){
      assertEquals(req.method,"PUT");
      assertEquals(req.headers.get("authorization"),"Basic "+btoa(env.CONTIPAY_API_KEY+":"+env.CONTIPAY_API_SECRET));
      const body=await req.json();assertEquals(body.reference,REF);assertEquals(body.amount,40);
      assertEquals(body.merchantId,12345);
      assertEquals(body.webhookUrl,env.SUPABASE_PUBLIC_URL+"/functions/v1/contipay-webhook");
      return f.providerFail?json({message:"fixture"},503):json({status:"success",paymentUrl:"https://contipay-fixture.invalid/checkout"});
    }
    // No unknown destination ever reaches the network; CI also grants no net permission.
    throw Error("Unexpected network destination in fixture: "+url.origin);
  };
  try {await test(f);}
  finally {globalThis.fetch=realFetch;for(const [k,v] of restore){if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);}}
}
const startRequest=()=>new Request("http://fixture.invalid/initiate",{method:"POST",headers:{Authorization:BEARER,"Content-Type":"application/json"},body:JSON.stringify({commerce_order_id:FIXTURE,method:"ecocash",external_ref:REF,amount:40,payer_msisdn:"0770000001",phone:"0770000001",return_url:"https://nissangtrauto.co.zw/checkout/return",cancel_url:"https://nissangtrauto.co.zw/checkout/cancel",result_url:"https://attacker.invalid/callback"})});
const hookRequest=(body:string,headers:Record<string,string>={})=>new Request("http://fixture.invalid/callback",{method:"POST",headers,body});
async function eco(status:string,secret=ECO_SECRET){
  return ecocashHook(hookRequest(JSON.stringify({sourceReference:REF,transactionStatus:status,transactionReference:"fixture-ecocash",allocations:[{sales_invoice_id:"ignored",amount:40}]}),{"x-ecocash-signature":secret}));
}
async function conti(status:string,valid=true){
  const raw=JSON.stringify({reference:REF,status,id:"fixture-contipay",allocations:[{sales_invoice_id:"ignored",amount:40}]});
  return contipayHook(hookRequest(raw,{"x-fixture-signature":valid?await contipaySignature(raw):"invalid"}));
}
async function paynow(status:string,options:{amount?:string,poll?:string,tamper?:boolean,key?:string}={}){
  const raw=await paynowForm({reference:REF,paynowreference:"fixture-provider",amount:options.amount??"40.00",status,pollurl:options.poll??""},options.key??KEY);
  return paynowHook(hookRequest(options.tamper?raw.replace("amount=40.00","amount=1.00"):raw));
}

Deno.test("all three real initiation handlers exercise configured credentials and exact provider requests",()=>withFixture(async f=>{
  for(const [name,start] of [["paynow",paynowStart],["ecocash",ecocashStart],["contipay",contipayStart]] as const){
    const response=await start(startRequest());const body=await response.json();
    assertEquals(response.status,200,JSON.stringify(body));
    assertEquals(body.stub,false);
    assertEquals(body.intent_id,FIXTURE);
    assert(f.calls.some(c=>c.name==="create_customer_"+name+"_intent"));
  }
  assertEquals(f.providerCalls.length,3);
}));
Deno.test("provider failures do not fabricate success or settle an intent",()=>withFixture(async f=>{
  f.providerFail=true;
  for(const start of [paynowStart,ecocashStart,contipayStart])assertEquals((await start(startRequest())).status,502);
  assertEquals(f.calls.filter(c=>c.name.startsWith("mark_")).length,0);
  f.providerFail=false;f.badHash=true;f.session=null;
  assertEquals((await paynowStart(startRequest())).status,502);
}));
Deno.test("configured callback signatures accepted; invalid signatures denied without settlement",()=>withFixture(async f=>{
  assertEquals((await eco("paid","bad")).status,401);
  assertEquals((await conti("paid",false)).status,401);
  assertEquals((await paynow("Paid",{tamper:true})).status,401);
  assertEquals(f.calls.length,0);
  for(const response of [await eco("paid"),await conti("paid"),await paynow("Paid")])assertEquals(response.status,200);
  assertEquals(f.calls.filter(c=>c.name.startsWith("mark_")).map(c=>[c.name,c.body.p_success]),[["mark_ecocash_settled",true],["mark_contipay_settled",true],["mark_paynow_settled",true]]);
}));
Deno.test("pending and unknown authenticated statuses never settle or fail payments",()=>withFixture(async f=>{
  for(const status of ["pending","processing","sent","unknown","unpaid"]){
    for(const response of [await eco(status),await conti(status),await paynow(status)]){
      assertEquals(response.status,200);assertEquals((await response.json()).ignored,true);
    }
  }
  assertEquals(f.calls.length,0);
}));
Deno.test("terminal declines produce failure RPC; repeat sends identical hash for DB deduplication",()=>withFixture(async f=>{
  assertEquals((await eco("declined")).status,200);
  assertEquals((await conti("failed")).status,200);
  f.pollStatus="Cancelled";
  assertEquals((await paynow("Cancelled")).status,200);
  assertEquals(f.calls.map(c=>c.body.p_success),[false,false,false]);
  assertEquals((await eco("declined")).status,200);
  assertEquals(f.calls[0].body.p_payload_hash,f.calls[3].body.p_payload_hash);
}));
Deno.test("Paynow confirms polled identity and amount and refuses failed or foreign poll",()=>withFixture(async f=>{
  assertEquals((await paynow("Paid",{poll:POLL})).status,200);
  const count=f.calls.length;
  f.pollRef="different";assertEquals((await paynow("Paid",{poll:POLL})).status,409);
  f.pollRef=REF;f.pollAmount="39.00";assertEquals((await paynow("Paid",{poll:POLL})).status,409);
  f.pollAmount="40.00";f.pollFail=true;assertEquals((await paynow("Paid",{poll:POLL})).status,502);
  f.pollFail=false;const prior=f.providerCalls.length;
  assertEquals((await paynow("Paid",{poll:"https://attacker.invalid/private"})).status,409);
  assertEquals(f.providerCalls.length,prior);
  assertEquals((await paynow("Paid",{amount:"1.00"})).status,409);
  assertEquals(f.calls.length,count);
}));
Deno.test("missing configured credentials cannot trigger unverified production settlement",()=>withFixture(async f=>{
  Deno.env.set("ENVIRONMENT","production");
  for(const k of ["PAYNOW_USD_INTEGRATION_KEY","PAYNOW_ZIG_INTEGRATION_KEY","ECOCASH_WEBHOOK_SECRET","CONTIPAY_WEBHOOK_HMAC_SECRET"])Deno.env.delete(k);
  for(const k of ["PAYNOW_ALLOW_UNVERIFIED_LOCAL","ECOCASH_ALLOW_UNVERIFIED_LOCAL","CONTIPAY_ALLOW_UNVERIFIED_LOCAL"])Deno.env.set(k,"1");
  assertEquals((await paynow("Paid")).status,401);
  assertEquals((await eco("paid")).status,503);
  assertEquals((await conti("paid")).status,401);
  assertEquals(f.calls.length,0);
}));


Deno.test("ZiG settlement uses ZiG merchant and converted amount; wrong merchant and amount cannot settle",()=>withFixture(async f=>{
  f.settlementCurrency="ZIG"; f.settlementAmount=1080;
  const response=await paynowStart(startRequest()); assertEquals(response.status,200,JSON.stringify(await response.json()));
  assertEquals((await paynow("Paid",{amount:"1080.00",key:KEY})).status,409);
  assertEquals((await paynow("Cancelled",{amount:"1080.00",key:KEY})).status,409);
  assertEquals((await paynow("Paid",{amount:"40.00",key:ZIG_KEY})).status,409);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
  f.pollAmount="1080.00";
  assertEquals((await paynow("Paid",{amount:"1080.00",key:ZIG_KEY,poll:POLL})).status,200);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,1);
}));
Deno.test("Missing ZiG pair never falls back to USD merchant",()=>withFixture(async f=>{
  f.settlementCurrency="ZIG"; f.settlementAmount=1080; Deno.env.delete("PAYNOW_ZIG_INTEGRATION_KEY");
  assertEquals((await paynowStart(startRequest())).status,503); assertEquals(f.providerCalls.length,0);
}));

Deno.test("retry reuses the verified checkout URL and never creates a second Paynow request",()=>withFixture(async f=>{
  assertEquals((await paynowStart(startRequest())).status,200);
  const count=f.providerCalls.length;
  const second=await paynowStart(startRequest()); assertEquals(second.status,200);
  assertEquals((await second.json()).reused,true);assertEquals(f.providerCalls.length,count);
}));
Deno.test("ambiguous initiation is quarantined and retry cannot create another provider transaction",()=>withFixture(async f=>{
  f.providerFail=true; assertEquals((await paynowStart(startRequest())).status,502);
  assertEquals(f.session?.state,"uncertain"); const count=f.providerCalls.length;
  f.providerFail=false; assertEquals((await paynowStart(startRequest())).status,409);assertEquals(f.providerCalls.length,count);
}));
Deno.test("provider refund is held for finance review and never posts a new payment",()=>withFixture(async f=>{
  f.pollStatus="Refunded";const response=await paynow("Refunded"); assertEquals(response.status,200);
  assertEquals((await response.json()).review,true);assertEquals(f.session?.state,"review");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
}));

Deno.test("missing callback is recovered by an authenticated polling worker",()=>withFixture(async f=>{
  assertEquals((await paynowStart(startRequest())).status,200);
  const bad=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":"wrong"}));
  assertEquals(bad.status,401);
  const response=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":env.WORKER_SHARED_SECRET}));
  assertEquals(response.status,200); const result=await response.json();
  assertEquals(result.checked,1); assertEquals(result.resolved,1);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,1);
}));
Deno.test("pending recovery polls again after five minutes, not an hour",()=>withFixture(async f=>{
  assertEquals((await paynowStart(startRequest())).status,200);
  f.pollStatus="Sent";
  const before=Date.now();
  const response=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":env.WORKER_SHARED_SECRET}));
  assertEquals(response.status,200);assertEquals((await response.json()).pending,1);
  const due=Date.parse(String(f.session?.next_check_at));
  assert(due>=before+300_000 && due<=Date.now()+300_000,"pending recovery due time");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
}));
Deno.test("a paid callback cannot post when provider poll is still pending",()=>withFixture(async f=>{
  f.pollStatus="Sent";const response=await paynow("Paid");assertEquals(response.status,200);
  assertEquals((await response.json()).ignored,true);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
}));

Deno.test("explicit provider rejection fails the intent without charging or leaving it uncertain",()=>withFixture(async f=>{
  f.providerRejected=true;assertEquals((await paynowStart(startRequest())).status,422);
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>c.body.p_success),[false]);
}));

const guestRequest=(token="a".repeat(64),origin="https://www.nissangtrauto.co.zw")=>new Request("http://fixture.invalid/initiate",{method:"POST",headers:{Authorization:"Bearer "+ANON,Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({guest_request_id:FIXTURE,guest_token:token,amount:0.01,return_url:"https://attacker.invalid/"})});
Deno.test("guest Paynow uses shared durable session with server amount; repeat reuses redirect",()=>withFixture(async f=>{
 const first=await paynowStart(guestRequest());assertEquals(first.status,200);assertEquals((await first.json()).checkout_url,"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture");
 const repeat=await paynowStart(guestRequest());assertEquals(repeat.status,200);assertEquals(f.providerCalls.length,1);
 assertEquals(f.session?.state,"ready");assertEquals(f.session?.currency,"USD");assertEquals(f.calls.filter(x=>x.name.startsWith("mark_")).length,0);
}));
Deno.test("guest Paynow rejects wrong tokens, foreign origins and disabled configuration",()=>withFixture(async f=>{
 assertEquals((await paynowStart(guestRequest("b".repeat(64)))).status,400);
 assertEquals((await paynowStart(guestRequest("bad"))).status,400);
 assertEquals((await paynowStart(guestRequest("a".repeat(64),"https://attacker.invalid"))).status,403);
 Deno.env.set("GUEST_PAYNOW_ENABLED","0");
 assertEquals((await paynowStart(guestRequest())).status,503);assertEquals(f.providerCalls.length,0);
}));
Deno.test("guest Paynow ambiguous initiation is quarantined by shared lifecycle",()=>withFixture(async f=>{
 f.providerFail=true;assertEquals((await paynowStart(guestRequest())).status,502);
 f.providerFail=false;assertEquals((await paynowStart(guestRequest())).status,409);
 assertEquals(f.providerCalls.length,1);assertEquals(f.session?.state,"uncertain");
}));
Deno.test("Paynow Failed callback marks intent failed and terminal without settling",()=>withFixture(async f=>{
  f.pollStatus="Failed";
  const hookRes=await paynow("Failed");
  assertEquals(hookRes.status,200);
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>[c.body.p_success,c.body.p_failure_reason]),[[false,"Paynow status: Failed"]]);
}));
Deno.test("Paynow Failed reconcile polling marks intent failed and terminal without settling",()=>withFixture(async f=>{
  f.pollStatus="Failed";
  assertEquals((await paynowStart(startRequest())).status,200);
  const reconcileRes=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":env.WORKER_SHARED_SECRET}));
  assertEquals(reconcileRes.status,200);
  const result=await reconcileRes.json();
  assertEquals(result.checked,1);assertEquals(result.resolved,1);
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>[c.body.p_success,c.body.p_failure_reason]),[[false,"Paynow status: Failed"]]);
}));
Deno.test("POS full-order ZiG Paynow initiation forwards settlement fields to RPC and uses ZiG merchant",()=>withFixture(async f=>{
  f.settlementCurrency="ZIG"; f.settlementAmount=1080;
  const posRes=await paynowStart(new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:BEARER,"Content-Type":"application/json"},
    body:JSON.stringify({
      pos_commerce_order_id:FIXTURE,
      method:"ecocash",
      external_ref:REF,
      settlement_currency:"ZIG",
      settlement_amount:1080,
      settlement_exchange_rate:27,
      return_url:"https://nissangtrauto.co.zw/checkout/return?order="+FIXTURE,
    }),
  }));
  assertEquals(posRes.status,200);
  const posRpc=f.calls.find(c=>c.name==="create_pos_paynow_intent");
  assert(posRpc,"create_pos_paynow_intent should be called");
  assertEquals(posRpc.body.p_settlement_currency,"ZIG");
  assertEquals(posRpc.body.p_settlement_amount,1080);
  assertEquals(posRpc.body.p_settlement_exchange_rate,27);
}));
Deno.test("POS split-leg ZiG Paynow initiation forwards settlement fields to RPC and uses ZiG merchant",()=>withFixture(async f=>{
  f.settlementCurrency="ZIG"; f.settlementAmount=1080;
  const splitRes=await paynowStart(new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:BEARER,"Content-Type":"application/json"},
    body:JSON.stringify({
      pos_split_leg_id:FIXTURE,
      method:"ecocash",
      settlement_currency:"ZIG",
      settlement_amount:1080,
      settlement_exchange_rate:27,
      return_url:"https://nissangtrauto.co.zw/checkout/return?order="+FIXTURE,
    }),
  }));
  assertEquals(splitRes.status,200);
  const splitRpc=f.calls.find(c=>c.name==="create_pos_split_paynow_intent");
  assert(splitRpc,"create_pos_split_paynow_intent should be called");
  assertEquals(splitRpc.body.p_settlement_currency,"ZIG");
  assertEquals(splitRpc.body.p_settlement_amount,1080);
  assertEquals(splitRpc.body.p_settlement_exchange_rate,27);
}));
Deno.test("paynowStart forwards trimmed payer authemail, authphone and authname into signed Paynow form body",()=>withFixture(async f=>{
  const res=await paynowStart(new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:BEARER,"Content-Type":"application/json"},
    body:JSON.stringify({
      commerce_order_id:FIXTURE,
      method:"ecocash",
      external_ref:REF,
      amount:40,
      authemail:" buyer@example.co.zw ",
      authphone:" +263771234567 ",
      authname:" Farai Dube ",
      return_url:"https://nissangtrauto.co.zw/checkout/return",
    }),
  }));
  assertEquals(res.status,200);
  assertEquals(f.lastInitiateFields?.authemail,"buyer@example.co.zw");
  assertEquals(f.lastInitiateFields?.authphone,"+263771234567");
  assertEquals(f.lastInitiateFields?.authname,"Farai Dube");
}));

Deno.test("paynowStart retries hosted checkout without authemail when Paynow Test Mode rejects mismatched authemail",()=>withFixture(async f=>{
  f.rejectTestModeAuthemail=true;
  const res=await paynowStart(new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:BEARER,"Content-Type":"application/json"},
    body:JSON.stringify({
      commerce_order_id:FIXTURE,
      method:"ecocash",
      external_ref:REF,
      amount:40,
      authemail:"customer@gmail.com",
      authphone:"+263771234567",
      authname:"Tapiwa Customer",
      return_url:"https://nissangtrauto.co.zw/checkout/return",
    }),
  }));
  const body=await res.json();
  assertEquals(res.status,200,JSON.stringify(body));
  assertEquals(body.checkout_url,"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture");
  assertEquals(f.providerCalls.length,2);
  assertEquals(f.lastInitiateFields?.authemail,undefined);
  assertEquals(f.lastInitiateFields?.authphone,"+263771234567");
  assertEquals(f.lastInitiateFields?.authname,"Tapiwa Customer");
}));

Deno.test("configured Paynow egress relay forwards initiate and reconcile polls with shared secret while preserving SHA-512 checks",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_RELAY_BASE_URL",RELAY_BASE);
  Deno.env.set("PAYNOW_RELAY_SECRET",RELAY_SECRET);
  const startRes=await paynowStart(startRequest());
  const startBody=await startRes.json();
  assertEquals(startRes.status,200,JSON.stringify(startBody));
  assertEquals(startBody.checkout_url,"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture");
  assertEquals(f.providerCalls,["10.78.0.2/interface/initiatetransaction"]);
  const recRes=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":env.WORKER_SHARED_SECRET}));
  const recBody=await recRes.json();
  assertEquals(recRes.status,200,JSON.stringify(recBody));
  assertEquals(recBody.resolved,1);
  assertEquals(f.providerCalls,["10.78.0.2/interface/initiatetransaction","10.78.0.2/Interface/CheckPayment/"]);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,1);
}));

Deno.test("Paynow egress relay fails closed when PAYNOW_RELAY_SECRET is absent",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_RELAY_BASE_URL",RELAY_BASE);
  Deno.env.delete("PAYNOW_RELAY_SECRET");
  const startRes=await paynowStart(startRequest());
  assertEquals(startRes.status,502);
  assertEquals(f.providerCalls.length,0);
  assertEquals(f.session?.state,"uncertain");
  f.session={intent_id:FIXTURE,state:"ready",currency:"USD",amount:40,poll_url:POLL,provider_ref:null,checkout_url:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture"};
  const hookRes=await paynow("Paid",{poll:POLL});
  assertEquals(hookRes.status,502);
  assertEquals(f.providerCalls.length,0);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
}));

Deno.test("foreign Paynow pollurl is still rejected with 409 even when egress relay is configured",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_RELAY_BASE_URL",RELAY_BASE);
  Deno.env.set("PAYNOW_RELAY_SECRET",RELAY_SECRET);
  const res=await paynow("Paid",{poll:"https://attacker.invalid/private"});
  assertEquals(res.status,409);
  assertEquals(f.providerCalls.length,0);
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
}));

const expressRequest=(overrides:Record<string,unknown>={})=>new Request("http://fixture.invalid/initiate",{
  method:"POST",
  headers:{Authorization:BEARER,"Content-Type":"application/json"},
  body:JSON.stringify({
    commerce_order_id:FIXTURE,
    checkout_mode:"mobile_express",
    method:"ecocash",
    external_ref:REF,
    amount:40,
    authemail:"buyer@example.co.zw",
    phone:"0771234567",
    return_url:"https://nissangtrauto.co.zw/checkout/return",
    ...overrides,
  }),
});

Deno.test("Paynow Mobile Express fails closed without creating a session when currency or relay flag is disabled",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_USD_INTEGRATION_ID","12345");
  const offRes=await paynowStart(expressRequest());
  assertEquals(offRes.status,503);
  assertEquals(f.session,null);
  assertEquals(f.providerCalls.length,0);

  Deno.env.set("PAYNOW_MOBILE_EXPRESS_USD_ENABLED","1");
  Deno.env.set("PAYNOW_RELAY_BASE_URL",RELAY_BASE);
  Deno.env.set("PAYNOW_RELAY_SECRET",RELAY_SECRET);
  const relayOffRes=await paynowStart(expressRequest());
  assertEquals(relayOffRes.status,503);
  assertEquals(f.session,null);
  assertEquals(f.providerCalls.length,0);

  assertEquals((await paynowStart(expressRequest({method:"visa"}))).status,400);
  assertEquals((await paynowStart(expressRequest({phone:"+263771234567"}))).status,400);
  assertEquals((await paynowStart(expressRequest({authemail:""}))).status,400);
  const badGuest=new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:"Bearer "+ANON,Origin:"https://www.nissangtrauto.co.zw","Content-Type":"application/json"},
    body:JSON.stringify({guest_request_id:FIXTURE,guest_token:"a".repeat(64),checkout_mode:"mobile_express"}),
  });
  assertEquals((await paynowStart(badGuest)).status,400);
}));

Deno.test("Paynow Mobile Express initiates without redirect, reuses instructions on retry, blocks cross-mode retry and settles via reconcile poll",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_USD_INTEGRATION_ID","12345");
  Deno.env.set("PAYNOW_MOBILE_EXPRESS_USD_ENABLED","1");
  Deno.env.set("PAYNOW_RELAY_BASE_URL",RELAY_BASE);
  Deno.env.set("PAYNOW_RELAY_SECRET",RELAY_SECRET);
  Deno.env.set("PAYNOW_MOBILE_EXPRESS_RELAY_ENABLED","1");

  const first=await paynowStart(expressRequest());
  const firstBody=await first.json();
  assertEquals(first.status,200,JSON.stringify(firstBody));
  assertEquals(firstBody.checkout_mode,"mobile_express");
  assertEquals(firstBody.checkout_url,null);
  assertEquals(firstBody.instructions,"Dial *151# or approve USSD prompt on handset");
  assertEquals("poll_url" in firstBody,false);
  assertEquals(f.session?.checkout_mode,"mobile_express");
  assertEquals(f.session?.merchant_trace,FIXTURE.replace(/-/g,""));
  assertEquals(f.providerCalls,["10.78.0.2/interface/remotetransaction"]);

  const retry=await paynowStart(expressRequest());
  const retryBody=await retry.json();
  assertEquals(retry.status,200);
  assertEquals(retryBody.reused,true);
  assertEquals(retryBody.instructions,"Dial *151# or approve USSD prompt on handset");
  assertEquals(f.providerCalls.length,1);

  // Switching an active mobile_express session to hosted checkout is refused (409)
  assertEquals((await paynowStart(startRequest())).status,409);

  // Worker polling settles the mobile_express session cleanly without checkout_url
  const recRes=await paynowHook(hookRequest(JSON.stringify({reconcile:true}),{"x-worker-secret":env.WORKER_SHARED_SECRET}));
  assertEquals(recRes.status,200);
  assertEquals((await recRes.json()).resolved,1);
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled" && c.body.p_success===true).length,1);
}));

Deno.test("Paynow Mobile Express explicit rejection fails intent (422) and ambiguous transport quarantines session (502)",()=>withFixture(async f=>{
  Deno.env.set("PAYNOW_ZIG_INTEGRATION_ID","67890");
  Deno.env.set("PAYNOW_MOBILE_EXPRESS_ZIG_ENABLED","1");
  f.settlementCurrency="ZIG";f.settlementAmount=1080;

  f.providerRejected=true;
  const rejected=await paynowStart(expressRequest({method:"onemoney"}));
  assertEquals(rejected.status,422);
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>c.body.p_success),[false]);

  f.providerRejected=false;f.providerFail=true;f.session=null;f.calls=[];
  const uncertain=await paynowStart(expressRequest({method:"onemoney"}));
  assertEquals(uncertain.status,502);
  assertEquals((f.session as Record<string,unknown>|null)?.state,"uncertain");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);
  f.providerFail=false;
  assertEquals((await paynowStart(expressRequest({method:"onemoney"}))).status,409);
}));

Deno.test("cancel_unpaid_order closes Created sessions, blocks Sent prompts, and settles Paid sessions",()=>withFixture(async f=>{
  const cancelReq=()=>new Request("http://fixture.invalid/initiate",{
    method:"POST",
    headers:{Authorization:BEARER,"Content-Type":"application/json"},
    body:JSON.stringify({action:"cancel_unpaid_order",commerce_order_id:FIXTURE}),
  });

  // Created hosted checkout can be cancelled cleanly after polling Paynow.
  f.pollStatus="Created";
  f.cancelState="provider_check_required";
  f.session={intent_id:FIXTURE,state:"ready",currency:"USD",amount:40,poll_url:POLL,provider_ref:null,checkout_url:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture"};
  const okRes=await paynowStart(cancelReq());
  const okBody=await okRes.json();
  assertEquals(okRes.status,200,JSON.stringify(okBody));
  assertEquals(okBody.ok,true);
  assertEquals(okBody.state,"cancelled");
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>c.body.p_success),[false]);

  // Active Sent mobile prompt blocks cancellation (409 in_flight).
  f.calls=[];
  f.pollStatus="Sent";
  f.cancelState="provider_check_required";
  f.session={intent_id:FIXTURE,state:"ready",currency:"USD",amount:40,poll_url:POLL,provider_ref:null,checkout_url:null};
  const sentRes=await paynowStart(cancelReq());
  const sentBody=await sentRes.json();
  assertEquals(sentRes.status,409,JSON.stringify(sentBody));
  assertEquals(sentBody.state,"in_flight");
  assertEquals(f.session?.state,"ready");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").length,0);

  // Paid transaction settles instead of cancelling (409 paid).
  f.calls=[];
  f.pollStatus="Paid";
  f.cancelState="provider_check_required";
  f.session={intent_id:FIXTURE,state:"ready",currency:"USD",amount:40,poll_url:POLL,provider_ref:null,checkout_url:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture"};
  const paidRes=await paynowStart(cancelReq());
  const paidBody=await paidRes.json();
  assertEquals(paidRes.status,409,JSON.stringify(paidBody));
  assertEquals(paidBody.state,"paid");
  assertEquals(f.session?.state,"terminal");
  assertEquals(f.calls.filter(c=>c.name==="mark_paynow_settled").map(c=>c.body.p_success),[true]);
}));
