import { loadAiConfiguration } from "../_shared/ai_provider.ts";
export const EMBEDDING_VERSION="gemini-embedding-2:768:v1";
export const EMBEDDING_DIMENSIONS=768;
export class EmbeddingPaymentRequired extends Error {
 constructor(){super("Embedding provider payment required");this.name="EmbeddingPaymentRequired";}
}
export type EmbeddingPhoto={mimeType:"image/jpeg"|"image/png"|"image/webp";base64:string};
export function validEmbedding(value:unknown):value is number[]{
 return Array.isArray(value)&&value.length===EMBEDDING_DIMENSIONS&&value.every(x=>typeof x==="number"&&Number.isFinite(x))&&value.some(x=>x!==0);
}
export async function embed(text:string,photo?:EmbeddingPhoto,document=false):Promise<number[]|null>{
 let stage="configuration";
 try {
  const cfg=await loadAiConfiguration();
  // Explicitly use the configured Gemini provider; never silently send images to another provider.
  if(!cfg||cfg.provider!=="gemini"){console.warn("storefront_embedding_provider_unavailable");return null;}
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
