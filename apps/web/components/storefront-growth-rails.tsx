"use client";
import Link from "next/link";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {loadCustomerVehicle} from "@/lib/customer-vehicle-session";
import {growthClient,loadGrowthProducts,purchaseSuggestions,type Campaign} from "@/lib/storefront-growth";
import type {CatalogListItem} from "@/lib/catalog-product";
import {ProductRail} from "./product-rail";
import {ProductMedia} from "./retail-card-actions";
import styles from "./storefront-growth.module.css";
export function StorefrontGrowthRails({itemId}:{itemId?:string}){
 const [campaigns,setCampaigns]=useState<(Campaign&{product:CatalogListItem})[]>([]);
 const [suggestions,setSuggestions]=useState<CatalogListItem[]>([]);
 const [popular,setPopular]=useState<CatalogListItem[]>([]);
 const [model,setModel]=useState("");
 useEffect(()=>{let active=true;let sequence=0;const c=createWebClient();if(!c)return;
 async function refresh(){const seq=++sequence;setCampaigns([]);setSuggestions([]);setPopular([]);const selected=loadCustomerVehicle()?.model;
 try{const client=c!;if(itemId){const data=await purchaseSuggestions(client,"together",itemId);if(active&&seq===sequence)setSuggestions(data);return;}
 const [camp,own,pop]=await Promise.all([growthClient(client).rpc("list_storefront_campaigns",{p_model:selected??null}),purchaseSuggestions(client,"buy_again"),selected?purchaseSuggestions(client,"popular_model",undefined,selected):Promise.resolve([])]);
 const rows=Array.isArray(camp.data)&&!camp.error?camp.data as Campaign[]:[];
 const products=await loadGrowthProducts(client,rows.map(r=>r.stock_item_id));if(!active||seq!==sequence)return;
 setCampaigns(rows.flatMap(row=>{const product=products.find(p=>p.id===row.stock_item_id);return product?[{...row,product}]:[]}));setSuggestions(own);setPopular(pop);setModel(selected??"");
 }catch{/* Existing discovery remains usable without optional growth data. */}}
 void refresh();window.addEventListener("gtr:selected-vehicle",refresh);const sub=c.auth.onAuthStateChange(()=>window.setTimeout(()=>void refresh(),0)).data.subscription;
 return()=>{active=false;sub.unsubscribe();window.removeEventListener("gtr:selected-vehicle",refresh)};
 },[itemId]);
 return <div className={styles.rails}>
 {campaigns.length>0&&<section aria-label="Current campaigns"><h2>Current campaigns</h2><div className={styles.campaigns}>{campaigns.map(c=><Link key={c.id} href={"/parts/"+c.stock_item_id}><ProductMedia item={c.product}/><strong>{c.title}</strong><span>{c.subtitle}</span><small>{c.product.name} →</small></Link>)}</div></section>}
 {suggestions.length>0&&<ProductRail title={itemId?"Frequently purchased together":"Buy again"} seeAllHref="/shop" items={suggestions}/>}
 {popular.length>0&&<><p className={styles.note}>Purchase trends for {model}; confirm exact fitment before buying.</p><ProductRail title={"Popular for "+model} seeAllHref="/shop" items={popular}/></>}
 </div>;
}
