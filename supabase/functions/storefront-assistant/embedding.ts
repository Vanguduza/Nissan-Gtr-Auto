import { loadAiConfiguration } from "../_shared/ai_provider.ts";
export const EMBEDDING_VERSION="gemini-embedding-2:768:v1";
export const EMBEDDING_DIMENSIONS=768;
export type EmbeddingPhoto={mimeType:"image/jpeg"|"image/png"|"image/webp";base64:string};
export function validEmbedding(value:unknown):value is number[]{
 return Array.isArray(value)&&value.length===EMBEDDING_DIMENSIONS&&value.every(x=>typeof x==="number"&&Number.isFinite(x))&&value.some(x=>x!==0);
}
export async function embed(text:string,photo?:EmbeddingPhoto,document=false):Promise<number[]|null>{
 try {
  const cfg=await loadAiConfiguration();
  // Explicitly use the configured Gemini provider; never silently send images to another provider.
  if(!cfg||cfg.provider!=="gemini")return null;
  const prompt=document?text:"task: search result | query: "+text;
  const response=await fetch("https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",{
   method:"POST",redirect:"error",signal:AbortSignal.timeout(12000),
   headers:{"Content-Type":"application/json","x-goog-api-key":cfg.api_key},
   body:JSON.stringify({model:"models/gemini-embedding-2",content:{parts:[{text:prompt},...(photo?[{inlineData:{mimeType:photo.mimeType,data:photo.base64}}]:[])]},outputDimensionality:EMBEDDING_DIMENSIONS})
  });
  if(!response.ok)return null;
  const payload=await response.json();const vector=payload?.embedding?.values;
  return validEmbedding(vector)?vector:null;
 }catch{return null;}
}
