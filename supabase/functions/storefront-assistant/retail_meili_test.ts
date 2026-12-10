import { assertEquals } from "jsr:@std/assert@1";
import { retailMeiliIds } from "./retail_meili.ts";
Deno.test("retail Meili search is bounded, scoped, and returns canonical IDs only",async()=>{
 const env={MEILI_HOST:"https://meili.fixture.invalid",MEILI_RETAIL_SEARCH_KEY:"fixture-search-only"};
 const old=new Map(Object.keys(env).map(k=>[k,Deno.env.get(k)]));
 for(const [k,v] of Object.entries(env))Deno.env.set(k,v);
 const real=globalThis.fetch;
 const id="00000000-0000-4000-8000-000000000150";
 globalThis.fetch=async(input,init)=>{
  const req=new Request(input,init);
  assertEquals(new URL(req.url).pathname,"/indexes/storefront_retail/search");
  const body=await req.json();assertEquals(body,{q:"filtar",limit:60,attributesToRetrieve:["id"]});
  return new Response(JSON.stringify({hits:[{id,secret:"never returned"},{id},{id:"internal-oem"}]}),{headers:{"Content-Type":"application/json"}});
 };
 try{assertEquals(await retailMeiliIds("filtar",1000),[id]);}
 finally{globalThis.fetch=real;for(const [k,v] of old){if(v===undefined)Deno.env.delete(k);else Deno.env.set(k,v);}}
});
