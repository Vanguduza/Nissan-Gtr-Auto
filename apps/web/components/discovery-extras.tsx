"use client";
import Link from "next/link";
import {useEffect,useState} from "react";
import {StorefrontGrowthRails} from "./storefront-growth-rails";
import {VehicleRecommendations} from "./vehicle-recommendations";
import {ProductRail} from "./product-rail";
import {createWebClient} from "@/lib/supabase";
import {listPublicProducts} from "@/lib/public-storefront";
import type {CatalogListItem} from "@/lib/catalog-product";
export function DiscoveryExtras(){
 const [stock,setStock]=useState<CatalogListItem[]>([]);
 useEffect(()=>{let active=true;const c=createWebClient();if(c)void listPublicProducts(c,{limit:100}).then(r=>{if(active&&r.ok)setStock(r.data)}).catch(()=>{});return()=>{active=false};},[]);
 const offers=stock.filter(p=>p.usd!=null&&p.listUsd!=null&&p.listUsd>p.usd);
 return <div style={{display:"grid",gap:"1.5rem",minWidth:0}}>
  <VehicleRecommendations publicStock={stock}/>
  {offers.length>0&&<ProductRail title="Special offers" seeAllHref="/shop" items={offers}/>}
  <StorefrontGrowthRails/>
  <section aria-label="Your Nissan ownership"><h2>Your Nissan ownership</h2><p><Link href="/account/loyalty">GTR Rewards</Link> · <Link href="/account/orders">Orders &amp; tracking</Link></p></section>
 </div>;
}
