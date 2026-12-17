import { assertEquals,assert } from "jsr:@std/assert@1";
import { handle } from "./handler.ts";

const ID="00000000-0000-4000-8000-000000000101", OTHER="00000000-0000-4000-8000-000000000102";
const env={SUPABASE_URL:"http://127.0.0.1:54321",SUPABASE_ANON_KEY:"fixture-anon",SUPABASE_SERVICE_ROLE_KEY:"fixture-runtime",GEMINI_API_KEY:"fixture-ai",GEMINI_MODEL:"fixture-model",MEILI_HOST:"",MEILI_SEARCH_KEY:"",MEILI_MASTER_KEY:"",CATALOG_SEARCH_BACKEND:"fts"};
const json=(value:unknown,status=200)=>new Response(JSON.stringify(value),{status,headers:{"content-type":"application/json"}});
type State={queries:string[];auth:boolean;quota:boolean;provider:boolean;calls:string[];image:boolean;semantic:boolean;paymentRequired:boolean;fitment?:string;fitmentComplete?:boolean;orderProjection?:Record<string,unknown>;caseProjection?:Record<string,unknown>;productProjection?:Record<string,unknown>[]};
async function fixture(fn:(s:State)=>Promise<void>){
 const old=new Map(Object.keys(env).map(k=>[k,Deno.env.get(k)]));
 for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
 const realFetch=globalThis.fetch;
 const state:State={queries:[],auth:true,quota:true,provider:true,calls:[],image:false,semantic:true,paymentRequired:false};
 globalThis.fetch=async(input,init)=>{
  const req=new Request(input,init),url=new URL(req.url);
  state.calls.push(url.pathname);
  if(url.origin===env.SUPABASE_URL){
   if(url.pathname==="/auth/v1/user")return state.auth?json({id:ID,aud:"authenticated",role:"authenticated",email:"fixture@example.invalid",email_confirmed_at:"2026-12-10T00:00:00Z",app_metadata:{},user_metadata:{},created_at:"2026-12-10T00:00:00Z"}):json({message:"invalid token"},401);
   if(url.pathname.endsWith("/get_gtr_customer_case_status")){
    assertEquals(req.headers.get("apikey"),env.SUPABASE_ANON_KEY);
    assertEquals(req.headers.get("Authorization"),"Bearer fixture-customer");
    const {p_case_id,p_case_kind}=await req.json();
    if(p_case_id!==ID)return json(null);
    return json({id:ID,kind:p_case_kind,status:p_case_kind==="return"?"requested":"open",updated_at:"2026-12-15T08:00:00Z",notes:"PRIVATE-FIXTURE",...state.caseProjection});
   }
   if(url.pathname.endsWith("/get_customer_order")){
    assertEquals(req.headers.get("apikey"),env.SUPABASE_ANON_KEY);
    assertEquals(req.headers.get("Authorization"),"Bearer fixture-customer");
    const {p_invoice_id}=await req.json();
    if(p_invoice_id!==ID)return json({message:"inaccessible order"},403);
    return json({commerce_order_id:ID,status:"dispatched",payment_exception:"private fixture",doc_type:"invoice",currency:"USD",total:19,amount_paid:9,amount_open:10,...state.orderProjection});
   }
   if(url.pathname.endsWith("/list_public_storefront_products")){
    assertEquals(req.headers.get("apikey"),env.SUPABASE_ANON_KEY);
    const args=await req.json();assert(args.p_query||args.p_id); // no unfiltered first-100 lookup
    if(args.p_query)state.queries.push(args.p_query);
    return json([{stock_item_id:ID,title:"Nissan oil filter",category:"Filters",qty_saleable:2},{stock_item_id:OTHER,title:"Out of stock part",qty_saleable:0}].filter(r=>!args.p_id||args.p_id===r.stock_item_id));
   }
   if(url.pathname.endsWith("/catalog-live-r2"))return json({
    source:"r2_epc",
    fitment:{
     status:state.fitment??"FITMENT_UNRESOLVED",
     release:"fixture-release",
     ...(state.fitment==="VERIFIED_NOT_FIT" && state.fitmentComplete!==false ? {coverage:"complete"} : {}),
    },
   });
   assertEquals(req.headers.get("apikey"),env.SUPABASE_SERVICE_ROLE_KEY);
   if(url.pathname.endsWith("/reserve_storefront_assistant_usage")){assertEquals((await req.json()).p_user_id,ID);return json(state.quota);}
   if(url.pathname.endsWith("/resolve_storefront_search_products")){const args=await req.json();assert(Array.isArray(args.p_ids));return json(state.productProjection??[{stock_item_id:ID,title:"Nissan oil filter",category:"Filters",qty_saleable:2}]);}
   if(url.pathname.endsWith("/search_storefront_embeddings"))return json(state.semantic?[{stock_item_id:ID,similarity:.85},{stock_item_id:OTHER,similarity:.7}]:[]);
   if(url.pathname==="/rest/v1/stock_items")return json([{id:ID,oem_part_number:"PRIVATE-FIXTURE"}]);
   if(url.pathname.endsWith("/get_ai_runtime_configuration"))return json({provider:"gemini",model:"fixture-model",api_key:"fixture-ai"});
  }
  if(url.hostname==="generativelanguage.googleapis.com"){
   assertEquals(req.headers.get("x-goog-api-key"),"fixture-ai");
   const body=await req.json();
   if(url.pathname.endsWith(":embedContent"))return state.paymentRequired?json({error:"fixture payment required"},402):json({embedding:{values:Array.from({length:768},(_,i)=>i===0?1:0)}});
   const parts=body.contents[0].parts;
   if(parts[0].text.startsWith("Extract"))return state.provider?json({candidates:[{content:{parts:[{text:JSON.stringify({terms:["filter"]})}]}}]}):json({error:"fixture unavailable"},503);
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

Deno.test("AI excludes independently verified non-fit candidates",()=>fixture(async s=>{
 s.fitment="VERIFIED_NOT_FIT";
 const response=await handle(request({query:"filter",consent:true,vehicleId:"variant-example"}));
 assertEquals(response.status,200);assertEquals((await response.json()).matches,[]);
}));
Deno.test("AI retains a candidate when the EPC response cannot prove non-fit",()=>fixture(async s=>{
 s.fitment="VERIFIED_NOT_FIT";s.fitmentComplete=false;
 const response=await handle(request({query:"filter",consent:true,vehicleId:"variant-example"}));
 assertEquals(response.status,200);assertEquals((await response.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters",fitment:"FITMENT_UNRESOLVED"}]);
}));
Deno.test("AI distinguishes verified fitment",()=>fixture(async s=>{
 s.fitment="VERIFIED_FIT";
 const response=await handle(request({query:"filter",consent:true,vehicleId:"variant-example"}));
 assertEquals(response.status,200);assertEquals((await response.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters",fitment:"VERIFIED_FIT"}]);
}));
Deno.test("public suggestions never call AI and return only stock IDs",()=>fixture(async s=>{
 const response=await handle(new Request("http://fixture.invalid/storefront-assistant?mode=suggest",{method:"POST",body:JSON.stringify({query:"filter"})}));
 assertEquals(response.status,200);assertEquals((await response.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters"}]);
 assert(!s.calls.some(x=>x.includes("generateContent")||x.includes("embedContent")));
}));

Deno.test("embedding HTTP 402 retains stock-only retrieval when extraction remains available",()=>fixture(async s=>{
 s.paymentRequired=true;const response=await handle(request({query:"filter",consent:true}));
 assertEquals(response.status,200);assertEquals((await response.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters"}]);
 assertEquals(s.calls.filter(x=>x.endsWith(":embedContent")).length,1);
 assert(!s.calls.some(x=>x.endsWith("/search_storefront_embeddings")));
}));


Deno.test("public storefront suggestions share the support catalogue enquiry parser",()=>fixture(async s=>{
 const suggest=(query:string)=>handle(new Request("http://fixture.invalid/storefront-assistant?mode=suggest",{
  method:"POST",body:JSON.stringify({query}),
 }));
 const response=await suggest("Do you stock an oil filter?");
 assertEquals(response.status,200);
 assertEquals((await response.json()).matches,[{id:ID,name:"Nissan oil filter",category:"Filters"}]);
 assertEquals(s.queries,["oil filter"]);
 assertEquals(s.calls,["/rest/v1/rpc/list_public_storefront_products"]);
 const review=await suggest("Can you find my order?");
 assertEquals(review.status,200);
 assertEquals((await review.json()).matches,[]);
 assertEquals(s.calls,["/rest/v1/rpc/list_public_storefront_products"]);
}));

Deno.test("private account questions are routed after authentication without AI or retail lookups",()=>fixture(async s=>{
 for(const [query,expected] of [
  ["Where is my delivery?","orders"],
  ["Could you send me a receipt?","orders"],
  ["I want to return this part","returns"],
  ["Can you prepare a quotation for two D40 wheel bearings?","quotation"],
  ["Can I download my quotation QT-PRIVATE?","quotation_account"],
  ["Track my order and confirm my payment","staff"],
 ]){
  const response=await handle(request({query,consent:true}));
  assertEquals(response.status,200);
  assertEquals(await response.json(),{matches:[],accountSupport:expected});
 }
 assertEquals(s.calls,Array(6).fill("/auth/v1/user"));
}));

Deno.test("exact order request uses the customer JWT and releases only owned status",()=>fixture(async s=>{
 const lookup=(id:string)=>handle(request({query:"Track my order "+id,consent:true}));
 const owned=await lookup(ID);
 assertEquals(await owned.json(),{matches:[],accountSupport:"orders",order:{id:ID,status:"Dispatched"}});
 const other=await lookup(OTHER);
 assertEquals(await other.json(),{matches:[],accountSupport:"orders"});
 const ambiguous=await lookup(ID+" or "+OTHER);
 assertEquals(await ambiguous.json(),{matches:[],accountSupport:"orders"});
 assertEquals(s.calls,[
  "/auth/v1/user","/rest/v1/rpc/get_customer_order",
  "/auth/v1/user","/rest/v1/rpc/get_customer_order",
  "/auth/v1/user",
 ]);
}));

Deno.test("private identifiers are not shared with catalogue or model calls",()=>fixture(async s=>{
 for(const query of [
  "An oil filter for VIN JN1AZ0CP9CT012345",
  "Find a filter for my email customer@example.test",
  "Please find oil filter and call 0771234567",
  "Show staff payroll records",
 ]){
  const response=await handle(request({query,consent:true}));
  assertEquals(await response.json(),{matches:[],accountSupport:"staff"});
 }
 const publicResponse=await handle(new Request("http://fixture.invalid/storefront-assistant?mode=suggest",{
   method:"POST",body:JSON.stringify({query:"+263771234567"}),
 }));
 assertEquals(await publicResponse.json(),{matches:[]});
 assertEquals(s.calls,Array(4).fill("/auth/v1/user"));
}));

Deno.test("exact payment summary exposes only verified recorded amounts and no private fields",()=>fixture(async s=>{
 const response=await handle(request({query:"Check my payment "+ID,consent:true}));
 assertEquals(response.status,200);
 const body=await response.json();
 const checkedAt=body.payment.checkedAt;
 assert(Number.isFinite(Date.parse(checkedAt)));
 assertEquals(body,{matches:[],accountSupport:"orders",payment:{id:ID,currency:"USD",total:19,paid:9,balance:10,checkedAt}});
 assertEquals(s.calls,["/auth/v1/user","/rest/v1/rpc/get_customer_order"]);
}));
Deno.test("payment lookup preserves ownership and rejects invalid or exceptional records",()=>fixture(async s=>{
 const lookup=(id:string)=>handle(request({query:"Check my payment "+id,consent:true}));
 const generic={matches:[],accountSupport:"orders"};
 assertEquals(await (await lookup(OTHER)).json(),generic);
 assertEquals(await (await lookup(ID+" "+OTHER)).json(),generic);
 for(const projection of [{currency:"EUR"},{amount_paid:"9"},{amount_open:-1},{status:"cancelled"},{commerce_order_id:OTHER},{doc_type:"quotation"}]){
  s.orderProjection=projection;
  assertEquals(await (await lookup(ID)).json(),generic);
 }
 assert(s.calls.every(c=>c==="/auth/v1/user"||c==="/rest/v1/rpc/get_customer_order"));
}));

Deno.test("unclassified private references and mixed multiline input bypass quota, retail and AI",()=>fixture(async s=>{
 const queries=[ID,"0771234567","Find brake pads for my account","refund status","oil filter\nprivate note"];
 for(const query of queries){
  const response=await handle(request({query,consent:true,image:"/9j/AAAA"}));
  assertEquals(await response.json(),{matches:[],accountSupport:"staff"});
  const suggest=await handle(new Request("http://fixture.invalid/storefront-assistant?mode=suggest",{
   method:"POST",body:JSON.stringify({query}),
  }));
  assertEquals(await suggest.json(),{matches:[]});
 }
 assertEquals(s.calls,Array(queries.length).fill("/auth/v1/user"));
}));

Deno.test("exact case status is owner-scoped, minimal, and never invokes models",()=>fixture(async s=>{
 for(const [query,kind,accountSupport,status] of [
  ["Return status ","return","returns","Requested — awaiting staff review"],
  ["Warranty claim status ","warranty","warranty","Open — awaiting review"],
 ]){
  const body=await (await handle(request({query:query+ID,consent:true}))).json();
  assertEquals(body,{matches:[],accountSupport,caseStatus:{id:ID,kind,status,updatedAt:"2026-12-15T08:00:00Z",checkedAt:body.caseStatus.checkedAt}});
  assert(Number.isFinite(Date.parse(body.caseStatus.checkedAt)));
  assertEquals(await (await handle(request({query:query+OTHER,consent:true}))).json(),{matches:[],accountSupport});
  assertEquals(await (await handle(request({query:query+ID+" "+OTHER,consent:true}))).json(),{matches:[],accountSupport});
 }
 for(const projection of [{id:OTHER},{kind:"warranty"},{status:"unknown"},{updated_at:"bad"}]){
  s.caseProjection=projection;
  assertEquals(await (await handle(request({query:"Return status "+ID,consent:true}))).json(),{matches:[],accountSupport:"returns"});
 }
 assertEquals(await (await handle(request({query:"Submit a warranty claim",consent:true}))).json(),{matches:[],accountSupport:"warranty"});
 assert(s.calls.every(c=>c==="/auth/v1/user"||c==="/rest/v1/rpc/get_gtr_customer_case_status"));
}));
Deno.test("delivery status uses exact owned order and recorded fulfillment mode only",()=>fixture(async s=>{
 s.orderProjection={fulfillment_mode:"dispatch",active_delivery_job_id:OTHER,tracking_token:"PRIVATE-FIXTURE"};
 const body=await (await handle(request({query:"Track my delivery "+ID,consent:true}))).json();
 assertEquals(body,{matches:[],accountSupport:"orders",delivery:{id:ID,mode:"dispatch",status:"Dispatched",checkedAt:body.delivery.checkedAt}});
 assert(Number.isFinite(Date.parse(body.delivery.checkedAt)));
 s.orderProjection={fulfillment_mode:"immediate",status:"ready_for_collection"};
 const collection=await (await handle(request({query:"Delivery status "+ID,consent:true}))).json();
 assertEquals(collection.delivery.mode,"immediate");
 assertEquals(collection.delivery.status,"Ready for collection");
 for(const projection of [{fulfillment_mode:"unknown"},{fulfillment_mode:"dispatch",doc_type:"quotation"}]){
  s.orderProjection=projection;
  assertEquals(await (await handle(request({query:"Track my delivery "+ID,consent:true}))).json(),{matches:[],accountSupport:"orders"});
 }
 assertEquals(await (await handle(request({query:"Track my delivery "+OTHER,consent:true}))).json(),{matches:[],accountSupport:"orders"});
 assert(s.calls.every(c=>c==="/auth/v1/user"||c==="/rest/v1/rpc/get_customer_order"));
}));

Deno.test("assistant enriches discovery cards with approved promotions and same-currency comparison",()=>fixture(async s=>{
 s.productProjection=[
  {stock_item_id:ID,title:"Nissan oil filter",category:"Filters",qty_saleable:2,reorder_point:3,unit_price:25,currency:"USD",discount_kind:"percent",discount_value:20,discount_description:"Filter promo"},
  {stock_item_id:OTHER,title:"OEM oil filter",category:"Filters",qty_saleable:8,reorder_point:3,unit_price:18,currency:"USD"},
 ];
 const res=await handle(request({query:"oil filter",consent:true}));
 assertEquals(res.status,200);
 const body=await res.json();
 assertEquals(body.matches,[
  {id:ID,name:"Nissan oil filter",category:"Filters",pricing:{unitPrice:25,effectivePrice:20,currency:"USD",promotion:{kind:"percent",value:20,effectivePrice:20,currency:"USD",savings:5,label:"Filter promo"}},stockStatus:"low_stock",availableQty:2},
  {id:OTHER,name:"OEM oil filter",category:"Filters",pricing:{unitPrice:18,effectivePrice:18,currency:"USD"},stockStatus:"in_stock",availableQty:8},
 ]);
 assertEquals(body.comparison,{currency:"USD",candidateCount:2,lowestEffectivePrice:18,highestEffectivePrice:20,lowestPriceId:OTHER,inStockCount:1,lowStockCount:1,verifiedFitCount:0,promotedCount:1});
}));

Deno.test("assistant suppresses comparison across mixed currencies",()=>fixture(async s=>{
 s.productProjection=[
  {stock_item_id:ID,title:"Nissan oil filter",category:"Filters",qty_saleable:5,unit_price:20,currency:"USD"},
  {stock_item_id:OTHER,title:"Local oil filter",category:"Filters",qty_saleable:4,unit_price:500,currency:"ZWG"},
 ];
 const body=await (await handle(request({query:"oil filter",consent:true}))).json();
 assertEquals(body.matches.length,2);
 assertEquals(body.comparison,undefined);
}));
