import { assertEquals,assert } from "jsr:@std/assert@1";
import { embed,embeddingVersion,OPENROUTER_EMBEDDING_MODEL,OPENROUTER_EMBEDDING_VERSION,EMBEDDING_VERSION } from "./embedding.ts";
import type { AiConfiguration } from "../_shared/ai_provider.ts";
Deno.test("OpenRouter embedding uses fixed version, image documents and text queries; rejects wrong vectors",async()=>{
 const cfg:AiConfiguration={provider:"openrouter",model:"openrouter/free",api_key:"fixture"};
 assertEquals(embeddingVersion(cfg),OPENROUTER_EMBEDDING_VERSION);assertEquals(embeddingVersion({...cfg,provider:"gemini"}),EMBEDDING_VERSION);
 const previous=globalThis.fetch;const requests:Record<string,any>[]=[];let wrong=false;let short=false;let paid=false;let catalogCalls=0;
 globalThis.fetch=async(input,init)=>{
  const r=new Request(input,init),url=new URL(r.url);
  if(url.pathname==="/api/v1/embeddings/models"){catalogCalls++;return Response.json({data:[{id:OPENROUTER_EMBEDDING_MODEL,architecture:{input_modalities:["text","image"],output_modalities:["embeddings"]},pricing:{prompt:"0",completion:paid?"0.1":"0"}}]});}
  assertEquals(url.href,"https://openrouter.ai/api/v1/embeddings");const body=await r.json();requests.push(body);
  assertEquals(body.model,OPENROUTER_EMBEDDING_MODEL);assertEquals(body.dimensions,768);assertEquals(body.provider.max_price,{prompt:0,completion:0,image:0,request:0});
  return Response.json({model:wrong?"another/model":body.model,data:[{embedding:Array.from({length:short?7:768},(_,i)=>i===0?1:0)}]});
 };
 try {
  paid=true;assertEquals(await embed("filter",undefined,false,cfg),null);assertEquals(requests.length,0);
  paid=false;const photo={mimeType:"image/jpeg" as const,base64:"fixture"};
  assert((await embed("catalogue filter",photo,true,cfg))?.length===768);assertEquals(requests[0].input_type,"search_document");assertEquals(requests[0].input[0].content[1].type,"image_url");
  assert((await embed("visual descriptor filter",photo,false,cfg))?.length===768);assertEquals(requests[1].input_type,"search_query");assertEquals(requests[1].input,"visual descriptor filter");assertEquals(catalogCalls,2);
  wrong=true;assertEquals(await embed("filter",undefined,false,cfg),null);wrong=false;short=true;assertEquals(await embed("filter",undefined,false,cfg),null);
 }finally{globalThis.fetch=previous;}
});
