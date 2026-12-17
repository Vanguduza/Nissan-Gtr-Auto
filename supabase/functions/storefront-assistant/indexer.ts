// Run in the trusted server-side Deno runtime, never in a browser or public handler.
// One bounded page per invocation. Persist cursor in scheduler; repeat from null for reconciliation.
import { loadAiConfiguration } from "../_shared/ai_provider.ts";
import { serviceClient } from "../_shared/auth_edge.ts";
import { embed,embeddingVersion,EmbeddingPaymentRequired,type EmbeddingPhoto } from "./embedding.ts";
type Source={stock_item_id:string;source_key:string;source_revision:string;title:string;category:string|null;image_path:string|null;document_text:string};
const uuid=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
function parseEmbeddingSnapshot(raw:unknown,after:string|null,limit:number):{ids:string[];sources:Source[]}{
 const invalid=()=>new Error("Invalid index snapshot");
 if(!raw||typeof raw!=="object"||!Number.isSafeInteger(limit))throw invalid();
 const {ids,sources}=raw as {ids:unknown;sources:unknown};
 if(!Array.isArray(ids)||!Array.isArray(sources)||ids.length>Math.min(Math.max(limit,1),50))throw invalid();
 let previous=after?.toLowerCase()??null;
 for(const id of ids){
  if(typeof id!=="string"||!uuid.test(id)||(previous!==null&&id<=previous))throw invalid();
  previous=id;
 }
 const allowed=new Set(ids), seen=new Set<string>();
 for(const source of sources){
  if(!source||typeof source!=="object")throw invalid();
  const s=source as Source;
  if(!allowed.has(s.stock_item_id)||typeof s.source_key!=="string"||!s.source_key||
    typeof s.source_revision!=="string"||!s.source_revision||typeof s.title!=="string"||
    typeof s.document_text!=="string"||!(s.category===null||typeof s.category==="string")||
    !(s.image_path===null||typeof s.image_path==="string"))throw invalid();
  const key=s.stock_item_id+":"+s.source_key;
  if(seen.has(key))throw invalid();
  seen.add(key);
 }
 return {ids,sources:sources as Source[]};
}
async function photo(path:string):Promise<EmbeddingPhoto>{
 const {data,error}=await serviceClient().storage.from("product-images").download(path);
 if(error||!data||data.size>6_000_000)throw new Error("Image unavailable or oversized");
 const b=new Uint8Array(await data.arrayBuffer());
 const mimeType=b[0]===255&&b[1]===216?"image/jpeg":b[0]===137&&b[1]===80&&b[2]===78?"image/png":String.fromCharCode(...b.slice(0,4))==="RIFF"&&String.fromCharCode(...b.slice(8,12))==="WEBP"?"image/webp":null;
 if(!mimeType)throw new Error("Unsupported image");
 let raw="";for(let i=0;i<b.length;i+=8192)raw+=String.fromCharCode(...b.subarray(i,i+8192));
 return {mimeType,base64:btoa(raw)};
}
export async function indexPage(after:string|null,limit=10){
 const db=serviceClient();
 const {data:snapshot,error:pageError}=await db.rpc("storefront_embedding_snapshot",{p_after:after,p_limit:limit});
 if(pageError)throw new Error("Index page unavailable");
 const {ids,sources}=parseEmbeddingSnapshot(snapshot,after,limit);
 if(!ids.length)return {next:null,indexed:0,unchanged:0,failed:0,done:true};
 const cfg=await loadAiConfiguration();const version=embeddingVersion(cfg);if(!version)throw new Error("Embedding provider unavailable");
 const {data:existing,error:readError}=await db.from("storefront_search_embeddings").select("stock_item_id,source_key,source_revision").eq("model",version).in("stock_item_id",ids);
 if(readError||!existing)throw new Error("Index state unavailable");
 const map=new Map(existing.map(r=>[r.stock_item_id+":"+r.source_key,r.source_revision]));
 const desired=new Set(sources.map(s=>s.stock_item_id+":"+s.source_key));
 let indexed=0,unchanged=0,failed=0,billingBlocked=false;
 for(const s of sources){
  if(map.get(s.stock_item_id+":"+s.source_key)===s.source_revision){unchanged++;continue;}
  try{
   // Finish stale-vector cleanup, but make no more provider calls after HTTP 402.
   if(billingBlocked)throw new EmbeddingPaymentRequired();
   const image=s.image_path?await photo(s.image_path):undefined;
   const vector=await embed("title: "+s.title+" | text: "+s.document_text,image,true,cfg);
   if(!vector)throw new Error("Embedding unavailable");
   const {error:writeError}=await db.from("storefront_search_embeddings").upsert({stock_item_id:s.stock_item_id,source_key:s.source_key,source_revision:s.source_revision,model:version,embedding:JSON.stringify(vector),indexed_at:new Date().toISOString()},{onConflict:"stock_item_id,source_key,model"});
   if(writeError){const code=typeof writeError.code==="string"&&/^(?:[0-9A-Z]{5}|PGRST[0-9]{3})$/.test(writeError.code)?writeError.code:"unknown";console.warn("storefront_embedding_write_"+code);throw new Error("Index write failed");}
   indexed++;
  }catch(error){
   if(error instanceof EmbeddingPaymentRequired)billingBlocked=true;
   failed++;
   const oldRevision=map.get(s.stock_item_id+":"+s.source_key);
   if(oldRevision){
    const {error:staleError}=await db.from("storefront_search_embeddings").delete().eq("stock_item_id",s.stock_item_id).eq("source_key",s.source_key).eq("model",version).eq("source_revision",oldRevision);
    if(staleError)failed++;
   }
  }
 }
 // Only remove sources that are definitively absent from the successful authoritative page.
 for(const r of existing)if(!desired.has(r.stock_item_id+":"+r.source_key)){
  const {error:deleteError}=await db.from("storefront_search_embeddings").delete().eq("stock_item_id",r.stock_item_id).eq("source_key",r.source_key).eq("model",version).eq("source_revision",r.source_revision);
  if(deleteError)failed++;
 }
 // The scheduler must retain its starting cursor until billing is restored.
 if(billingBlocked)throw new EmbeddingPaymentRequired();
 return {next:ids.at(-1)??null,indexed,unchanged,failed,done:false};
}
if(import.meta.main){
 const cursor=Deno.args[0]||null;
 if(cursor&&!/^[0-9a-f-]{36}$/i.test(cursor))throw new Error("Invalid cursor");
 console.log(JSON.stringify(await indexPage(cursor,10)));
}
