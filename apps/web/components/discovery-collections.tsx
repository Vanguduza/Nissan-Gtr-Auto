"use client";
import Link from "next/link";
import { useEffect,useState } from "react";
import { Car,Filter,CircleDot,Droplets,ArrowUpDown,Zap,Gift,Truck } from "@/components/icons";
import { modelArtworkFilename } from "@/lib/storefront-model-art";
import { createWebClient } from "@/lib/supabase";
import { listVehicleMaster,VehicleCascade } from "@/lib/vehicle-catalog";
import styles from "./discovery-collections.module.css";
const tasks=[{title:"Routine servicing",cat:"filters",Icon:Filter},{title:"Brake service",cat:"brakes",Icon:CircleDot},{title:"Cooling system",cat:"cooling",Icon:Droplets},{title:"Suspension",cat:"suspension",Icon:ArrowUpDown},{title:"Electrical repairs",cat:"electrical",Icon:Zap}];
const preferred=["navara","x-trail","np200","note","march","serena","tiida","qashqai","juke","altima"];
export function DiscoveryCollections(){
 const [models,setModels]=useState<string[]>([]);
 const [art,setArt]=useState<Record<string,string>>({});
 const [failed,setFailed]=useState<Record<string,boolean>>({});
 useEffect(()=>{let active=true;const c=createWebClient();if(c)void listVehicleMaster(c).then(r=>{
 if(!active||!r.ok)return;
 const all=VehicleCascade.models(r.data,"Nissan");
 const choices=preferred.flatMap(p=>{const match=all.find(m=>m.toLowerCase().includes(p));return match?[match]:[];}).filter((v,i,a)=>a.indexOf(v)===i).slice(0,8);
 setModels(choices);
 setArt(Object.fromEntries(choices.flatMap(model=>{const name=modelArtworkFilename(model);return name?[[model,c.storage.from("vehicle-artwork").getPublicUrl(name).data.publicUrl]]:[]})));
 }).catch(()=>{});return()=>{active=false};},[]);
 return <div className={styles.collections}>
 {process.env.NEXT_PUBLIC_STOREFRONT_ASSISTANT_ENABLED==="1"&&<section aria-label="AI parts assistant"><header><h2>Find a part with AI</h2><Link href="/parts-assistant">Describe or upload a photo →</Link></header></section>}
 <section aria-label="Shop by maintenance task"><header><h2>Shop by maintenance task</h2><Link href="/kits">Service kits →</Link></header>
 <ul className={styles.track}>{tasks.map(({title,cat,Icon})=><li key={cat}><Link href={"/shop?cat="+cat}><Icon size={27} aria-hidden/><strong>{title}</strong><small>Explore parts →</small></Link></li>)}</ul></section>
 {models.length>0&&<section aria-label="Shop by Nissan model"><header><h2>Shop by Nissan model</h2><Link href="/vehicle">All vehicles →</Link></header>
 <ul className={styles.models}>{models.map(model=><li key={model}><Link href={"/vehicle?model="+encodeURIComponent(model)}><span className={styles.modelArt}>{art[model]&&!failed[model]?/* eslint-disable-next-line @next/next/no-img-element */ <img src={art[model]} loading="lazy" alt="" onError={()=>setFailed(v=>({...v,[model]:true}))}/>:<Car size={30} aria-hidden/>}</span><strong>{model.replace(/^Nissan\s+/i,"")}</strong><small>Select variant</small></Link></li>)}</ul></section>}
 <section aria-label="Your Nissan ownership"><header><h2>Your Nissan ownership</h2></header><div className={styles.ownership}><Link href="/account/loyalty"><Gift size={23}/><span>GTR Rewards<small>View your loyalty balance</small></span></Link><Link href="/account/orders"><Truck size={23}/><span>Orders & tracking<small>Track or revisit your orders</small></span></Link></div></section>
 </div>;
}
