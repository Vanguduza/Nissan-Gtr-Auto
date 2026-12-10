import type { SupabaseClient } from "@gtr/supabase-client";
import {loadPublicProduct} from "./public-storefront";
import type {CatalogListItem} from "./catalog-product";
export type Campaign={id:string;title:string;subtitle:string;stock_item_id:string;target_model?:string|null;starts_at?:string;ends_at?:string;display_order?:number;enabled?:boolean};
export type Reminder={id:string;title:string;due_date:string;completed:boolean;notify_sms?:boolean;notified_at?:string|null};
export type PriceWatch={id:string;stock_item_id:string;title:string;target_usd:number;current_usd:number|null;triggered:boolean;notify_sms?:boolean;notified_at?:string|null};
export function growthClient(c:SupabaseClient){
 return c as unknown as {
 rpc:(name:string,args?:Record<string,unknown>)=>Promise<{data:unknown;error:{message:string}|null}>;
 from:(name:string)=>{
 select:(cols:string)=>{order:(column:string,opts:{ascending:boolean})=>{limit:(n:number)=>Promise<{data:unknown;error:{message:string}|null}>}};
 insert:(values:Record<string,unknown>)=>Promise<{error:{message:string}|null}>;
 update:(values:Record<string,unknown>)=>{eq:(col:string,id:string)=>Promise<{error:{message:string}|null}>};
 delete:()=>{eq:(col:string,id:string)=>Promise<{error:{message:string}|null}>};
 };
 };
}
export async function loadGrowthProducts(c:SupabaseClient,ids:string[]):Promise<CatalogListItem[]>{
 const rows=await Promise.all([...new Set(ids)].slice(0,12).map(id=>loadPublicProduct(c,id)));
 return rows.flatMap(r=>r.ok&&r.data.id?[{id:r.data.id,oem:"",name:r.data.name,category:r.data.category,usd:r.data.usd,zig:null,stock:r.data.stock,imageUrls:r.data.productImages,listUsd:r.data.listUsd}]:[]);
}
export async function purchaseSuggestions(c:SupabaseClient,mode:"buy_again"|"together"|"popular_model",item?:string,model?:string){
 const r=await growthClient(c).rpc("list_storefront_purchase_suggestions",{p_mode:mode,p_item:item??null,p_model:model??null});
 if(r.error||!Array.isArray(r.data))return [];
 return loadGrowthProducts(c,r.data.flatMap(x=>typeof x.stock_item_id==="string"?[x.stock_item_id]:[]));
}
