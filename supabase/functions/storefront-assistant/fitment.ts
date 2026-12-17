import { serviceClient } from "../_shared/auth_edge.ts";
export type FitmentStatus="VERIFIED_FIT"|"VERIFIED_NOT_FIT"|"FITMENT_UNRESOLVED";
export async function validateFitment(ids:string[],vehicleId:string,token:string):Promise<Map<string,FitmentStatus>>{
 const result=new Map<string,FitmentStatus>(ids.map(id=>[id,"FITMENT_UNRESOLVED"]));
 const base=Deno.env.get("SUPABASE_URL"),anon=Deno.env.get("SUPABASE_ANON_KEY");
 if(!base||!anon||!ids.length)return result;
 try{
  const {data,error}=await serviceClient().from("stock_items").select("id,oem_part_number").in("id",ids.slice(0,6));
  if(error||!data)return result;
  await Promise.allSettled(data.map(async r=>{
   const url=new URL(base.replace(/\/$/,"")+"/functions/v1/catalog-live-r2");
   url.searchParams.set("action","fitment-check");url.searchParams.set("maker","nissan");url.searchParams.set("vehicle_id",vehicleId);url.searchParams.set("oem",r.oem_part_number);
   const response=await fetch(url,{headers:{Authorization:"Bearer "+token,apikey:anon},signal:AbortSignal.timeout(6000),redirect:"error"});
   if(!response.ok)return;
   const body = await response.json();
   const evidence = body?.fitment;
   if (body?.source !== "r2_epc" || typeof evidence?.release !== "string" || !evidence.release.trim()) return;
   const status = evidence.status;
   if (status === "VERIFIED_FIT" || (status === "VERIFIED_NOT_FIT" && evidence.coverage === "complete")) {
    result.set(r.id, status);
   }
  }));
 }catch{/* Never guess fitment. */}
 return result;
}
