import { assertEquals,assert } from "jsr:@std/assert@1";
import { handle } from "./handler.ts";

const ID="00000000-0000-4000-8000-000000000101", OTHER="00000000-0000-4000-8000-000000000102";
const env={SUPABASE_URL:"http://127.0.0.1:54321",SUPABASE_ANON_KEY:"fixture-anon",SUPABASE_SERVICE_ROLE_KEY:"fixture-runtime",GEMINI_API_KEY:"fixture-ai",GEMINI_MODEL:"fixture-model"};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
type State={auth:boolean;quota:boolean;provider:boolean;calls:string[];image:boolean};
async function fixture(fn:(s:State)=>Promise<void>){
 const old=new Map(Object.keys(env).map(k=>[k,Deno.env.get(k)]));
 for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
 const realFetch=globalThis.fetch;
 const state:State={auth:true,quota:true,provider:true,calls:[],image:false};
 globalThis.fetch=async(input,init)=>{
  const req=new Request(input,init),url=new URL(req.url);
  state.calls.push(url.pathname);
  if(url.origin===env.SUPABASE_URL){
   if(url.pathname==="/auth/v1/user")return state.auth?json({id:ID,aud:"authenticated",role:"authenticated",email:"fixture@example.invalid",email_confirmed_at:"2026-12-10T00:00:00Z",app_metadata:{},user_metadata:{},created_at:"2026-12-10T00:00:00Z"}):json({message:"invalid token"},401);
   if(url.pathname.endsWith("/list_public_storefront_products")){
    assertEquals(req.headers.get("apikey"),env.SUPABASE_ANON_KEY);
    return json([{stock_item_id:ID,title:"Nissan oil filter",category:"Filters",qty_saleable:2},{stock_item_id:OTHER,title:"Out of stock part",qty_saleable:0}]);
   }
   assertEquals(req.headers.get("apikey"),env.SUPABASE_SERVICE_ROLE_KEY);
   if(url.pathname.endsWith("/reserve_storefront_assistant_usage")){assertEquals((await req.json()).p_user_id,ID);return json(state.quota);}
   if(url.pathname.endsWith("/get_ai_runtime_configuration"))return json({provider:"gemini",model:"fixture-model",api_key:"fixture-ai"});
  }
  if(url.hostname==="generativelanguage.googleapis.com"){
   assertEquals(req.headers.get("x-goog-api-key"),"fixture-ai");
   const body=await req.json(),parts=body.contents[0].parts;
   assert(parts[0].text.includes("Nissan oil filter"));assert(!parts[0].text.includes("Out of stock part"));
   state.image=parts[1]?.inlineData?.mimeType==="image/jpeg";
   return state.provider?json({candidates:[{content:{parts:[{text:JSON.stringify({matches:[0,0,1,-1,"0",999]})}]}}]}):json({error:"fixture unavailable"},503);
  }
  throw new Error("Unexpected network destination");
 };
 try{await fn(state);}finally{globalThis.fetch=realFetch;for(const [k,v] of old){if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);}}
}
function request(body:unknown,auth=true){return new Request("http://fixture.invalid/storefront-assistant",{method:"POST",headers:{"content-type":"application/json",...(auth?{Authorization:"Bearer fixture-customer"}:{})},body:JSON.stringify(body)});}
Deno.test("assistant text and photo return only stocked catalog candidates",()=>fixture(async s=>{
 const text=await handle(request({query:"filter",consent:true}));assertEquals(text.status,200);
 assertEquals((await text.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters"}]);
 const photo=await handle(request({query:"",consent:true,image:"/9j/AAAA"}));assertEquals(photo.status,200);
 assert(s.image);assertEquals((await photo.json()).matches.length,1);
}));
Deno.test("assistant requires account and explicit consent before quota or provider call",()=>fixture(async s=>{
 assertEquals((await handle(request({query:"filter",consent:true},false))).status,401);
 assertEquals(s.calls,[]);
 assertEquals((await handle(request({query:"filter",consent:false}))).status,400);
 assert(!s.calls.some(x=>x.includes("reserve_storefront_assistant_usage")));
 s.auth=false;
 assertEquals((await handle(request({query:"filter",consent:true}))).status,401);
 assert(!s.calls.some(x=>x.includes("generateContent")));
}));
Deno.test("assistant quota and provider errors do not invent results",()=>fixture(async s=>{
 s.quota=false;
 assertEquals((await handle(request({query:"filter",consent:true}))).status,429);
 assert(!s.calls.some(x=>x.includes("generateContent")));
 s.quota=true;s.provider=false;
 const response=await handle(request({query:"filter",consent:true}));assertEquals(response.status,503);
 assertEquals((await response.json()).matches,undefined);
}));
