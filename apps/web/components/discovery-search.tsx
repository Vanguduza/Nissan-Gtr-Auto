"use client";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect,useState } from "react";
import { Search,Package } from "@/components/icons";
import { PriceDual } from "@/components/price-dual";
import { createWebClient } from "@/lib/supabase";
import { listPublicProducts } from "@/lib/public-storefront";
import { normalizeDiscoveryQuery } from "@/lib/storefront-discovery";
import { partHref,type CatalogListItem } from "@/lib/catalog-product";
import styles from "./sticky-garage-bar.module.css";
import discovery from "./discovery-search.module.css";
export function DiscoverySearch(){
 const router=useRouter();
 const [q,setQ]=useState("");const [open,setOpen]=useState(false);const [rows,setRows]=useState<CatalogListItem[]>([]);const [state,setState]=useState("idle");
 const query=normalizeDiscoveryQuery(q);
 useEffect(()=>{
  if(!open||query.length<2){setRows([]);setState("idle");return;}
  let active=true;setRows([]);setState("loading");
  const timer=window.setTimeout(async()=>{
   try {const c=createWebClient();if(!c)throw new Error("Unavailable");
    const r=await listPublicProducts(c,{query,limit:5});
    if(active){setRows(r.ok?r.data:[]);setState(r.ok?"ready":"error");}
   }catch{if(active)setState("error");}
  },250);
  return()=>{active=false;window.clearTimeout(timer);};
 },[query,open]);
 return <div className={discovery.wrap} onBlur={e=>{if(!e.currentTarget.contains(e.relatedTarget))setOpen(false);}} onKeyDown={e=>{if(e.key==="Escape")setOpen(false);}}>
 <form className={styles.search} action="/shop" method="get" role="search" onSubmit={e=>{e.preventDefault();setOpen(false);router.push("/shop?q="+encodeURIComponent(query));}}>
  <input name="q" value={q} onChange={e=>{setQ(e.target.value);setOpen(true);}} onFocus={()=>setOpen(true)} autoComplete="off" placeholder="Search parts" aria-label="Search parts" aria-controls="live-part-suggestions" aria-expanded={open&&query.length>=2}/>
  <button type="submit" aria-label="Search"><Search size={21} aria-hidden/></button>
 </form>
 {open&&query.length>=2&&<div className={discovery.suggestions} id="live-part-suggestions">
  {state==="loading"?<p role="status">Finding parts…</p>:state==="error"?<p>Search the shop for results.</p>:rows.length===0?<p>No matching stocked parts.</p>:rows.map(item=><Link href={partHref(item)} key={item.id} onClick={()=>setOpen(false)}>
   <span className={discovery.thumb}>{item.imageUrls?.[0]?/* eslint-disable-next-line @next/next/no-img-element */ <img src={item.imageUrls[0]} alt="" loading="lazy"/>:<Package size={24} aria-hidden/>}</span>
   <span>{item.name}{item.category&&<small>{item.category}</small>}</span>{item.usd!=null&&<PriceDual usd={item.usd}/>}
  </Link>)}
  <Link href={"/shop?q="+encodeURIComponent(query)} onClick={()=>setOpen(false)}>View all results for “{query}” →</Link>
 </div>}
 </div>;
}
