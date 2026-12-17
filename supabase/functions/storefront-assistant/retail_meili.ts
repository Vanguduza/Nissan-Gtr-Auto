/** Dedicated public retail index, distinct from the staff technical EPC index. */
export async function retailMeiliIds(term:string,limit:number,signal?:AbortSignal):Promise<string[]>{
 const host=Deno.env.get("MEILI_HOST")?.trim();
 const key=Deno.env.get("MEILI_RETAIL_SEARCH_KEY")?.trim();
 if(!host||!key)throw new Error("Retail search index unavailable");
 const response=await fetch(host.replace(/\/$/,"")+"/indexes/storefront_retail/search",{
  method:"POST",headers:{"Authorization":"Bearer "+key,"Content-Type":"application/json"},
  body:JSON.stringify({q:term,limit:Math.max(1,Math.min(limit,60)),attributesToRetrieve:["id"]}),
  signal:signal ? AbortSignal.any([signal,AbortSignal.timeout(2500)]) : AbortSignal.timeout(2500),redirect:"error"
 });
 if(!response.ok)throw new Error("Retail search index unavailable");
 const data=await response.json();
 if(!Array.isArray(data?.hits))throw new Error("Invalid retail search result");
 return [...new Set<string>(data.hits.flatMap((h:{id?:unknown})=>typeof h?.id==="string"&&/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(h.id)?[h.id]:[]))];
}
