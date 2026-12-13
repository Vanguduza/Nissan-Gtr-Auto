import { loadAiConfiguration } from "../_shared/ai_provider.ts";
import { retailMeiliIds } from "./retail_meili.ts";
import { embed, embeddingVersion, OPENROUTER_EMBEDDING_VERSION, type EmbeddingPhoto } from "./embedding.ts";
import { anonClient, serviceClient } from "../_shared/auth_edge.ts";
import { meiliConfig, searchMeiliCatalog, catalogSearchBackend } from "../_shared/meili_search.ts";

export type RetailRow={stock_item_id:string;title:string;category:string|null;qty_saleable:number;unit_price?:number;currency?:string;created_at?:string;reorder_point?:number|null;discount_kind?:string;discount_value?:number;discount_description?:string|null;image_paths?:string[]|null};
const clean=(v:unknown)=>typeof v==="string"?v.trim().replace(/\s+/g," ").slice(0,120):"";
export function retrievalTerms(query:string,raw:unknown):string[]{
 const suggested=raw&&typeof raw==="object"?(raw as {terms?:unknown}).terms:null;
 const terms=[clean(query),...(Array.isArray(suggested)?suggested.slice(0,8).map(clean):[])];
 return [...new Set(terms.filter(t=>t.length>=2))].slice(0,5);
}
export function mergeRetail(groups:RetailRow[][],limit=40):RetailRow[]{
 const byId=new Map<string,RetailRow>(),scores=new Map<string,number>();
 for(const group of groups){const seen=new Set<string>();for(const [i,r] of group.entries()){
  if(!r||typeof r.stock_item_id!=="string"||typeof r.title!=="string"||!(Number(r.qty_saleable)>0))continue;
  if(seen.has(r.stock_item_id))continue;seen.add(r.stock_item_id);
  byId.set(r.stock_item_id,r);scores.set(r.stock_item_id,(scores.get(r.stock_item_id)??0)+1/(20+i));
 }}
 return [...byId.values()].sort((a,b)=>(scores.get(b.stock_item_id)??0)-(scores.get(a.stock_item_id)??0)).slice(0,limit);
}
export async function publicRetailRows(
  query: string,
  limit: number,
  signal?: AbortSignal,
  productId: string | null = null,
): Promise<RetailRow[]> {
  const request = anonClient().rpc("list_public_storefront_products", {
    p_id: productId,
    p_query: query,
    p_category_needles: [],
    p_sort: "name",
    p_min_usd: null,
    p_max_usd: null,
    p_limit: limit,
  });
  const { data, error } = await (signal ? request.abortSignal(signal) : request);
  if (error || !Array.isArray(data)) throw new Error("Retail retrieval unavailable");
  return data as RetailRow[];
}
async function hydrate(ids:string[],signal?:AbortSignal):Promise<RetailRow[]>{
 if(!ids.length)return [];
 const request=serviceClient().rpc("resolve_storefront_search_products",{p_ids:ids.slice(0,60)});
 const {data,error}=await (signal?request.abortSignal(signal):request);
 if(error||!Array.isArray(data))throw new Error("Stock hydration unavailable");
 return data as RetailRow[];
}
/** Merge only retail-index candidates with the live public catalogue.
 * This path never queries the staff EPC search index or a model provider.
 */
export async function publicSupportRetailRows(
  query: string,
  limit: number,
  signal: AbortSignal,
): Promise<RetailRow[]> {
  if (Deno.env.get("WAHA_SUPPORT_RETAIL_INDEX_ENABLED") !== "true") {
    return publicRetailRows(query, limit, signal);
  }
  const [catalogue, index] = await Promise.allSettled([
    publicRetailRows(query, limit, signal),
    retailMeiliIds(query, limit, signal).then((ids) => hydrate(ids, signal)),
  ]);
  const matches = mergeRetail([
    catalogue.status === "fulfilled" ? catalogue.value : [],
    index.status === "fulfilled" ? index.value : [],
  ], limit);
  if (!matches.length && (catalogue.status === "rejected" || index.status === "rejected")) {
    throw Error("Public retail retrieval incomplete");
  }
  return matches;
}
async function indexedRows(term:string,limit:number):Promise<RetailRow[]>{
 // Retail-only IDs from Meilisearch are never trusted as stock/price records.
 if(Deno.env.get("MEILI_RETAIL_SEARCH_KEY")?.trim()){
  try {
   const ids=await retailMeiliIds(term,limit);
   return await hydrate(ids);
  }catch{/* The existing technical Meili path and public database remain fallbacks. */}
 }
 if(!meiliConfig()||catalogSearchBackend()==="fts")throw new Error("Index unavailable");
 const hits=await searchMeiliCatalog("part",term,{limit:Math.min(limit*2,50)});
 const oems=[...new Set(hits.results.flatMap(h=>h.type==="part"&&h.oem_part_number?[h.oem_part_number]:[]))];
 if(!oems.length)return [];
 const {data,error}=await serviceClient().from("stock_items").select("id,oem_part_number").in("oem_part_number",oems).limit(50);
 if(error||!data)throw new Error("Index lookup unavailable");
 const ids=new Map(data.map(x=>[String(x.oem_part_number),String(x.id)]));
 const ordered=oems.flatMap(o=>ids.has(o)?[ids.get(o)!]:[]).slice(0,limit);
 return await hydrate(ordered);
}
export async function semanticRows(query:string,photo?:EmbeddingPhoto):Promise<RetailRow[]>{
 const cfg=await loadAiConfiguration();const version=embeddingVersion(cfg);
 if(!version)throw new Error("Embedding provider unavailable");
 const vector=await embed(query,photo,false,cfg);
 if(!vector)throw new Error("Embedding provider unavailable");
 const {data,error}=version===OPENROUTER_EMBEDDING_VERSION?await serviceClient().rpc("search_storefront_embeddings_model",{p_embedding:JSON.stringify(vector),p_model:version,p_limit:30}):await serviceClient().rpc("search_storefront_embeddings",{p_embedding:JSON.stringify(vector),p_limit:30});
 if(error||!Array.isArray(data))throw new Error("Semantic index unavailable");
 // Candidate similarity never implies fitment or saleability. Hydrate every result.
 const ids=[...new Set(data.filter(r=>typeof r.stock_item_id==="string"&&Number.isFinite(Number(r.similarity))).map(r=>String(r.stock_item_id)))].slice(0,30);
 return await hydrate(ids);
}
export async function retrieveRetail(terms:string[],limit=40,semantic?:Promise<RetailRow[]>):Promise<RetailRow[]>{
 if(!terms.length&&!semantic)return [];
 const results=await Promise.allSettled([...terms.slice(0,5).flatMap(t=>[publicRetailRows(t,Math.min(limit,60)),indexedRows(t,Math.min(limit,50))]),...(semantic?[semantic]:[])]);
 const groups=results.flatMap(r=>r.status==="fulfilled"?[r.value]:[]);
 if(!groups.length)throw new Error("Retail retrieval unavailable");
 return mergeRetail(groups,limit);
}
