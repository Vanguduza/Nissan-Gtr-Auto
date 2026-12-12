import { assertEquals } from "jsr:@std/assert@1";
import { retrievalTerms,mergeRetail,publicSupportRetailRows } from "./retrieval.ts";
import { validEmbedding } from "./embedding.ts";
const row=(id:string,qty=1)=>({stock_item_id:id,title:id,category:null,qty_saleable:qty});
Deno.test("query extraction bounds and deduplicates untrusted model output",()=>{
 assertEquals(retrievalTerms("  oil filter ",{terms:["oil filter","oil    element",null,"a","brake","wheel","pump","extra"]}),["oil filter","oil element","brake","wheel","pump"]);
});
Deno.test("fusion deduplicates, excludes unavailable inventory, and rewards independent retrieval",()=>{
 assertEquals(mergeRetail([[row("a"),row("b"),row("b"),row("out",0)],[row("b"),row("c")]]).map(r=>r.stock_item_id),["b","a","c"]);
});
Deno.test("retrieved item beyond initial page remains eligible",()=>{
 const stock=Array.from({length:150},(_,i)=>row("part-"+i));
 assertEquals(mergeRetail([[stock[149]]]).map(r=>r.stock_item_id),["part-149"]);
});
Deno.test("embedding validator rejects malformed, zero, and nonfinite vectors",()=>{
 assertEquals(validEmbedding(Array(768).fill(0)),false);
 assertEquals(validEmbedding(Array(768).fill(NaN)),false);
 assertEquals(validEmbedding(Array(767).fill(1)),false);
 assertEquals(validEmbedding(Array(768).fill(.01)),true);
});

Deno.test("WAHA retrieval hydrates only public retail-index IDs and preserves catalogue fallback", async () => {
 const env={SUPABASE_URL:"https://supabase.fixture.invalid", SUPABASE_ANON_KEY:"public-fixture",
  SUPABASE_SERVICE_ROLE_KEY:"server-fixture", MEILI_HOST:"https://search.fixture.invalid",
  MEILI_RETAIL_SEARCH_KEY:"retail-fixture", WAHA_SUPPORT_RETAIL_INDEX_ENABLED:"true"};
 const previous=new Map(Object.keys(env).map(key=>[key,Deno.env.get(key)]));
 const original=globalThis.fetch;
 const id="00000000-0000-4000-8000-000000000051";
 const paths:string[]=[];
 let unavailable=false;
 let saleable=true;
 let fallbackMatch=true;
 try {
  for(const [key,value] of Object.entries(env))Deno.env.set(key,value);
  globalThis.fetch=async (input,init)=>{
   const req=new Request(input,init);
   const {pathname}=new URL(req.url);
   paths.push(pathname);
   switch(pathname){
    case "/indexes/storefront_retail/search":
     assertEquals(req.headers.get("authorization"),"Bearer retail-fixture");
     assertEquals((await req.json()).attributesToRetrieve,["id"]);
     return Response.json(unavailable?{error:"fixture"}:{hits:[{id}]},{status:unavailable?503:200});
    case "/rest/v1/rpc/resolve_storefront_search_products":
     assertEquals(req.headers.get("apikey"),"server-fixture");
     assertEquals(await req.json(),{p_ids:[id]});
     return Response.json(saleable?[row(id)]:[]);
    case "/rest/v1/rpc/list_public_storefront_products":
     assertEquals(req.headers.get("apikey"),"public-fixture");
     return Response.json(unavailable&&fallbackMatch?[row(id)]:[]);
    default: throw Error("Unexpected retrieval destination");
   }
  };
  const signal=AbortSignal.timeout(4000);
  assertEquals((await publicSupportRetailRows("oil element",5,signal)).map(result=>result.stock_item_id),[id]);
  saleable=false;
  assertEquals(await publicSupportRetailRows("oil element",5,signal),[]);
  unavailable=true;
  assertEquals((await publicSupportRetailRows("oil filter",5,signal)).map(result=>result.stock_item_id),[id]);
  fallbackMatch=false;
  const partial=await Promise.allSettled([publicSupportRetailRows("unknown part",5,signal)]);
  assertEquals(partial[0].status,"rejected");
  Deno.env.set("WAHA_SUPPORT_RETAIL_INDEX_ENABLED","false");
  paths.length=0;
  await publicSupportRetailRows("oil filter",5,signal);
  assertEquals(paths,["/rest/v1/rpc/list_public_storefront_products"]);
 } finally {
  globalThis.fetch=original;
  for(const [key,value] of previous){if(value===undefined)Deno.env.delete(key);else Deno.env.set(key,value);}
 }
});
