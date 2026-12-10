import { assert, assertEquals } from "jsr:@std/assert@1";
import { selectFreeModels, runFreeOpenRouter } from "./openrouter_routing.ts";
const ultra="nvidia/nemotron-3-ultra-550b-a55b:free", vision="nvidia/nemotron-3.5-super-vl:free", flint="recursive/flint-v1.1:free", liquid="liquid/lfm-3-1.7b:free", light="nvidia/nemotron-3.5-lightning:free";
function model(id:string, image=false, json=true, reasoning=true){return {id,context_length:100000,architecture:{input_modalities:image?["text","image"]:["text"],output_modalities:["text"]},supported_parameters:["max_tokens",...(json?["response_format"]:[]),...(reasoning?["reasoning"]:[])],pricing:{prompt:"0",completion:"0"}};}
const models=[model(ultra,false,false),model(vision,true),model(flint),model(liquid,false,true,false),model(light,false,false),model("google/gemma-4-31b-it:free",true),model("provider/paid"),{...model("provider/falsely-free:free"),pricing:{prompt:"0",completion:"0.01"}},{...model("provider/image-charge:free",true),pricing:{prompt:"0",completion:"0",image:"0.01"}}];
Deno.test("task routing distinguishes finance, vision, stock, marketing and routine analysis",()=>{
 assertEquals(selectFreeModels(models,{task:"finance"},100),[ultra,flint]);
 assertEquals(selectFreeModels(models,{task:"finance",image:{mimeType:"image/jpeg",base64:"test"},json:true},100),[vision,"google/gemma-4-31b-it:free"]);
 assertEquals(selectFreeModels(models,{task:"inventory",json:true},100),[flint,"google/gemma-4-31b-it:free"]);
 assertEquals(selectFreeModels(models,{task:"marketing"},100),[liquid,flint]);
 assertEquals(selectFreeModels(models,{task:"operations"},100),[light,flint]);
 assertEquals(selectFreeModels(models,{task:"finance",json:true},100),[flint]);
});
Deno.test("pricing, context and modality are mandatory even in fallback",()=>{
 assertEquals(selectFreeModels(models,{task:"finance"},200000),[]);
 assertEquals(selectFreeModels([model("provider/paid"),{...model("provider/invalid:free"),pricing:{prompt:"",completion:"0"}}],{},100),[]);
 assertEquals(selectFreeModels([model(ultra,false,false)],{task:"vision",json:true},100),[]);
});
Deno.test("free API enforces task routing, zero-price controls, bounded fallback and payment stop",async()=>{
 const previous=globalThis.fetch;const requests:Record<string,any>[]=[];let status=503;let invalidJson=false;let charge=false;let truncated=false;let privacy=false;
 globalThis.fetch=async(input,init)=>{
  const r=new Request(input,init);const url=new URL(r.url);
  if(url.pathname==="/api/v1/models")return Response.json({data:models});
  assertEquals(url.href,"https://openrouter.ai/api/v1/chat/completions");
  const body=await r.json();requests.push(body);
  assertEquals(body.provider.max_price,{prompt:0,completion:0,image:0,request:0});assertEquals(body.provider.data_collection,"deny");assert(body.provider.require_parameters);
  if(requests.length===1&&status!==200)return privacy?Response.json({error:{message:"No endpoints found matching your data policy"}},{status}):new Response(null,{status});
  return Response.json({model:body.model,usage:{cost:charge?0.1:0},choices:[{finish_reason:truncated&&requests.length===1?"length":"stop",message:{content:invalidJson?"not-json":body.response_format?'{"terms":["filter"]}':"Aggregate findings"}}]});
 };
 try {
  const finance=await runFreeOpenRouter("fixture", "Revenue totals",{task:"finance"});assert(finance.used);assertEquals(finance.model,flint);assertEquals(requests.map(x=>x.model),[ultra,flint]);
  requests.length=0;status=200;
  const image=await runFreeOpenRouter("fixture", "Part photo",{task:"vision",json:true,image:{mimeType:"image/jpeg",base64:"fixture"}});assert(image.used);assertEquals(image.model,vision);assertEquals(image.data,{terms:["filter"]});assertEquals(requests[0].messages[0].content[1].type,"image_url");
  requests.length=0;status=402;assertEquals((await runFreeOpenRouter("fixture","Revenue",{task:"finance"})).error,"ai_provider_http_402");assertEquals(requests.length,1);
  requests.length=0;status=200;truncated=true;const recovered=await runFreeOpenRouter("fixture","Stock",{task:"inventory",json:true,maxOutputTokens:180});assert(recovered.used);assertEquals(recovered.model,"google/gemma-4-31b-it:free");assertEquals(requests[0].max_tokens,2048);assertEquals(requests[0].reasoning,{effort:"low",exclude:true});assertEquals(requests.length,2);truncated=false;
  requests.length=0;status=404;privacy=true;assert((await runFreeOpenRouter("fixture","Stock",{task:"inventory",json:true})).used);assertEquals(requests.length,2);privacy=false;
  requests.length=0;status=200;invalidJson=true;assertEquals((await runFreeOpenRouter("fixture","Part",{task:"search",json:true})).error,"ai_invalid_json");assertEquals(requests.length,2);
  requests.length=0;invalidJson=false;charge=true;assertEquals((await runFreeOpenRouter("fixture","Revenue",{task:"finance"})).error,"ai_unexpected_cost");assertEquals(requests.length,1);
 }finally{globalThis.fetch=previous;}
});
