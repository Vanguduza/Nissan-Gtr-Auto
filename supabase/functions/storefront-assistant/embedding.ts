import { loadAiConfiguration, type AiConfiguration } from "../_shared/ai_provider.ts";
export const EMBEDDING_VERSION="gemini-embedding-2:768:v1";
export const EMBEDDING_DIMENSIONS=768;
export const OPENROUTER_EMBEDDING_MODEL="nvidia/nemotron-3.5-embed-1b:free";
export const OPENROUTER_EMBEDDING_VERSION="openrouter:nemotron-3.5-embed-1b:768:v1";
export function embeddingVersion(cfg:AiConfiguration|null):string|null{return cfg?.provider==="gemini"?EMBEDDING_VERSION:cfg?.provider==="openrouter"?OPENROUTER_EMBEDDING_VERSION:null;}
let freeEmbeddingUntil=0;
async function verifyFreeEmbedding(){
 if(Date.now()<freeEmbeddingUntil)return true;
 const r=await fetch("https://openrouter.ai/api/v1/embeddings/models",{signal:AbortSignal.timeout(6000),redirect:"error"});
 if(!r.ok)return false;
 const data=(await r.json()).data;
 const m=Array.isArray(data)?data.find(m=>m.id===OPENROUTER_EMBEDDING_MODEL):null;
 const zero=(v:unknown)=>(typeof v==="number"||typeof v==="string"&&v.trim()!=="")&&Number(v)===0;
 if(!m||!m.architecture?.input_modalities?.includes("text")||!m.architecture?.input_modalities?.includes("image")||!m.architecture?.output_modalities?.includes("embeddings")||!m.pricing||!zero(m.pricing.prompt)||!zero(m.pricing.completion)||!Object.values(m.pricing).every(zero))return false;
 freeEmbeddingUntil=Date.now()+300000;return true;
}
export class EmbeddingPaymentRequired extends Error {
 constructor(){super("Embedding provider payment required");this.name="EmbeddingPaymentRequired";}
}
export type EmbeddingPhoto={mimeType:"image/jpeg"|"image/png"|"image/webp";base64:string};
export function validEmbedding(value:unknown):value is number[]{
 return Array.isArray(value)&&value.length===EMBEDDING_DIMENSIONS&&value.every(x=>typeof x==="number"&&Number.isFinite(x))&&value.some(x=>x!==0);
}
export async function embed(text:string,photo?:EmbeddingPhoto,document=false,configuration?:AiConfiguration|null):Promise<number[]|null>{
 let stage="configuration";
 try {
  const cfg=configuration===undefined?await loadAiConfiguration():configuration;
  // Snapshot provider per page/query; never mix vector spaces or switch providers silently.
  if(!cfg||!embeddingVersion(cfg)){console.warn("storefront_embedding_provider_unavailable");return null;}
  if(cfg.provider==="openrouter"){
   if(!await verifyFreeEmbedding()){console.warn("storefront_embedding_free_model_unavailable");return null;}
   // Nemotron retrieval queries are text. The vision model supplies visual search terms;
   // catalogue photo documents may include image input in the same embedding space.
   const input=document&&photo?[{content:[{type:"text",text},{type:"image_url",image_url:{url:"data:"+photo.mimeType+";base64,"+photo.base64}}]}]:text;
   stage="request";
   const r=await fetch("https://openrouter.ai/api/v1/embeddings",{method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),headers:{"Content-Type":"application/json",Authorization:"Bearer "+cfg.api_key},body:JSON.stringify({model:OPENROUTER_EMBEDDING_MODEL,input,input_type:document?"search_document":"search_query",dimensions:EMBEDDING_DIMENSIONS,encoding_format:"float",provider:{require_parameters:true,data_collection:"deny",max_price:{prompt:0,completion:0,image:0,request:0}}})});
   if(!r.ok){console.warn("storefront_embedding_http_"+r.status);if(r.status===402)throw new EmbeddingPaymentRequired();return null;}
   stage="response";const raw=await r.json();const v=raw?.data?.[0]?.embedding;
   if(raw?.model!==OPENROUTER_EMBEDDING_MODEL&&raw?.model!=="nvidia/nemotron-3.5-embed-1b-20261021"){console.warn("storefront_embedding_wrong_model");return null;}
   if(!validEmbedding(v)){console.warn("storefront_embedding_invalid_vector");return null;}return v;
  }
  const prompt=document?text:"task: search result | query: "+text;
  stage="request";
  const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",{
   method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
   headers:{"Content-Type":"application/json","x-goog-api-key":cfg.api_key},
   body:JSON.stringify({content:{parts:[{text:prompt},...(photo?[{inlineData:{mimeType:photo.mimeType,data:photo.base64}}]:[])]},output_dimensionality:EMBEDDING_DIMENSIONS})
  });
  if(!response.ok){console.warn("storefront_embedding_http_"+response.status);if(response.status===402)throw new EmbeddingPaymentRequired();return null;}
  stage="response";
  const payload=await response.json();const vector=payload?.embedding?.values;
  if(!validEmbedding(vector)){console.warn("storefront_embedding_invalid_vector");return null;}
  return vector;
 }catch(error){if(error instanceof EmbeddingPaymentRequired)throw error;console.warn("storefront_embedding_failure_"+stage);return null;}
}
