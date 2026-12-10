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
const HMAC = "fixture-contipay-callback-key-not-live";
const ECO_SECRET = "fixture-ecocash-callback-not-live";
const ANON = "fixture-anon-key";
const ROLE = "fixture-service-role";
const BEARER = "Bearer fixture-customer-token";
const POLL = "https://www.paynow.co.zw/Interface/CheckPayment/?guid=fixture";
const env: Record<string,string> = {
  SUPABASE_URL:"http://127.0.0.1:54321",
  SUPABASE_PUBLIC_URL:"https://api.nissangtrauto.co.zw",
  SUPABASE_ANON_KEY:ANON,
  SUPABASE_SERVICE_ROLE_KEY:ROLE,
  ENVIRONMENT:"test",
  PAYNOW_INTEGRATION_ID:"fixture-integration-id",
  PAYNOW_INTEGRATION_KEY:KEY,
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
async function paynowSignature(values:string[]){
  return hex(await crypto.subtle.digest("SHA-512",new TextEncoder().encode(values.join("")+KEY))).toUpperCase();
}
async function paynowForm(entries:Record<string,string>){
  const p=new URLSearchParams(entries);
  p.set("hash",await paynowSignature(Object.values(entries)));
  return p.toString();
}
async function contipaySignature(body:string){
  const key=await crypto.subtle.importKey("raw",new TextEncoder().encode(HMAC),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  return hex(await crypto.subtle.sign("HMAC",key,new TextEncoder().encode(body)));
}

type Call={name:string,body:Record<string,unknown>,authorization:string|null};
type Fixture={calls:Call[],providerCalls:string[],pollStatus:string,pollRef:string,pollAmount:string,pollFail:boolean,providerFail:boolean,badHash:boolean,dbAmount:number,guestClaimed:boolean,guestRedirect:string|null};
async function withFixture(test:(f:Fixture)=>Promise<void>){
  const restore=new Map(Object.keys(env).map(k=>[k,Deno.env.get(k)]));
  for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
  const realFetch=globalThis.fetch;
  const f:Fixture={calls:[],providerCalls:[],pollStatus:"Paid",pollRef:REF,pollAmount:"40.00",pollFail:false,providerFail:false,badHash:false,dbAmount:40,guestClaimed:false,guestRedirect:null};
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
          if(f.guestRedirect)return json({state:"redirect",checkout_url:f.guestRedirect});
          if(f.guestClaimed)return json({state:"pending_review"});
          f.guestClaimed=true;return json({state:"claimed",intent_id:FIXTURE,reference:REF,amount:40});
        }
        if(name==="record_guest_paynow_checkout"){
          assertEquals(auth,"Bearer "+ROLE);assertEquals(body.p_intent_id,FIXTURE);
          f.guestRedirect=String(body.p_checkout_url);return json(true);
        }
        if(name.startsWith("create_customer_")){
          assertEquals(auth,BEARER); assertEquals(body.p_sales_invoice_id,FIXTURE);
          return json(FIXTURE);
        }
        if(name.startsWith("mark_")&&name.endsWith("_settled")){
          assertEquals(auth,"Bearer "+ROLE);
          assertEquals(body.p_external_ref,REF);
          assertEquals(body.p_allocations,null);
          assert(typeof body.p_payload_hash==="string"&&body.p_payload_hash.length===64);
          return json(FIXTURE);
        }
        throw Error("Unexpected RPC "+name);
      }
      if(/^\/rest\/v1\/(paynow|ecocash|contipay)_payment_intents$/.test(url.pathname)){
        if(req.method==="PATCH")return new Response(null,{status:204});
        assertEquals(req.method,"GET");
        return json([{id:FIXTURE,external_ref:REF,amount:f.dbAmount,currency:"USD",payer_msisdn:"263770000001",metadata:{}}]);
      }
      throw Error("Unexpected database request");
    }
    f.providerCalls.push(url.hostname+url.pathname);
    if(url.href==="https://www.paynow.co.zw/interface/initiatetransaction"){
      assertEquals(req.method,"POST");const p=new URLSearchParams(await req.text());
      const signature=p.get("hash");p.delete("hash");
      assertEquals(signature,await paynowSignature([...p.values()]));
      assertEquals(p.get("id"),env.PAYNOW_INTEGRATION_ID);
      assertEquals(p.get("reference"),REF);assertEquals(p.get("amount"),"40.00");
      assertEquals(p.get("resulturl"),env.SUPABASE_PUBLIC_URL+"/functions/v1/paynow-webhook");
      if(f.guestClaimed)assertEquals(p.get("returnurl"),"https://www.nissangtrauto.co.zw/cart");
      if(f.providerFail)return new Response("status=Error&error=fixture", {status:503});
      const raw=await paynowForm({Status:"Ok",BrowserUrl:"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture",PollUrl:POLL});
      return new Response(f.badHash?raw.replace("Status=Ok","Status=Bad"):raw);
    }
    if(url.href===POLL){
      assertEquals(req.method,"POST");
      if(f.pollFail)return new Response("fixture unavailable",{status:503});
      return new Response(await paynowForm({reference:f.pollRef,paynowreference:"fixture-provider",amount:f.pollAmount,status:f.pollStatus,pollurl:POLL}));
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
async function paynow(status:string,options:{amount?:string,poll?:string,tamper?:boolean}={}){
  const raw=await paynowForm({reference:REF,paynowreference:"fixture-provider",amount:options.amount??"40.00",status,pollurl:options.poll??""});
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
  f.providerFail=false;f.badHash=true;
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
  assertEquals((await paynow("Paid",{poll:"https://attacker.invalid/private"})).status,502);
  assertEquals(f.providerCalls.length,prior);
  assertEquals((await paynow("Paid",{amount:"1.00"})).status,409);
  assertEquals(f.calls.length,count);
}));
Deno.test("missing configured credentials cannot trigger unverified production settlement",()=>withFixture(async f=>{
  Deno.env.set("ENVIRONMENT","production");
  for(const k of ["PAYNOW_INTEGRATION_KEY","ECOCASH_WEBHOOK_SECRET","CONTIPAY_WEBHOOK_HMAC_SECRET"])Deno.env.delete(k);
  for(const k of ["PAYNOW_ALLOW_UNVERIFIED_LOCAL","ECOCASH_ALLOW_UNVERIFIED_LOCAL","CONTIPAY_ALLOW_UNVERIFIED_LOCAL"])Deno.env.set(k,"1");
  assertEquals((await paynow("Paid")).status,401);
  assertEquals((await eco("paid")).status,503);
  assertEquals((await conti("paid")).status,401);
  assertEquals(f.calls.length,0);
}));



const guestRequest=(token="a".repeat(64),origin="https://www.nissangtrauto.co.zw")=>new Request("http://fixture.invalid/initiate",{method:"POST",headers:{Authorization:"Bearer "+ANON,Origin:origin,"Content-Type":"application/json"},body:JSON.stringify({guest_request_id:FIXTURE,guest_token:token,amount:0.01,return_url:"https://attacker.invalid/"})});
Deno.test("guest Paynow starts one server-priced provider attempt; repeat returns stored redirect",()=>withFixture(async f=>{
 const first=await paynowStart(guestRequest());assertEquals(first.status,200);assertEquals((await first.json()).checkout_url,"https://www.paynow.co.zw/Payment/ConfirmPayment/fixture");
 const repeat=await paynowStart(guestRequest());assertEquals(repeat.status,200);assertEquals(f.providerCalls.length,1);
 assertEquals(f.calls.filter(x=>x.name==="record_guest_paynow_checkout").length,1);
 assertEquals(f.calls.filter(x=>x.name.startsWith("mark_")).length,0);
}));
Deno.test("guest Paynow rejects wrong tokens, foreign origins and disabled configuration",()=>withFixture(async f=>{
 assertEquals((await paynowStart(guestRequest("b".repeat(64)))).status,400);
 assertEquals((await paynowStart(guestRequest("bad"))).status,400);
 assertEquals((await paynowStart(guestRequest("a".repeat(64),"https://attacker.invalid"))).status,403);
 Deno.env.set("GUEST_PAYNOW_ENABLED","0");
 assertEquals((await paynowStart(guestRequest())).status,503);assertEquals(f.providerCalls.length,0);
}));
Deno.test("guest Paynow ambiguous initiation never automatically repeats",()=>withFixture(async f=>{
 f.providerFail=true;assertEquals((await paynowStart(guestRequest())).status,502);
 f.providerFail=false;assertEquals((await paynowStart(guestRequest())).status,409);
 assertEquals(f.providerCalls.length,1);assertEquals(f.guestRedirect,null);
}));
