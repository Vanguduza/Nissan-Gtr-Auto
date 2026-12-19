"use client";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient} from "@/lib/storefront-growth";
import styles from "@/app/(storefront)/parts/[oem]/pdp.module.css";
type Content={description:string;specifications:{label:string;value:string}[];installation_notes:string;video_url:string|null;published?:boolean};
export function StorefrontProductContent({itemId,refreshKey=0}:{itemId:string;refreshKey?:number}){
 const [content,setContent]=useState<Content|null>(null);
 useEffect(()=>{let active=true;const c=createWebClient();setContent(null);if(c)void growthClient(c).rpc("get_storefront_product_content",{p_stock_item_id:itemId}).then(r=>{if(active&&!r.error&&r.data&&typeof r.data==="object"&&!Array.isArray(r.data)&&Array.isArray((r.data as Content).specifications))setContent(r.data as Content)}).catch(()=>{});return()=>{active=false}},[itemId,refreshKey]);
 if(!content)return null;
 const video=content.video_url&&/^https:\/\/(www\.youtube\.com\/watch\?v=[A-Za-z0-9_-]{11}|youtu\.be\/[A-Za-z0-9_-]{11}|vimeo\.com\/[0-9]+)$/.test(content.video_url)?content.video_url:null;
 return <>
 {content.description&&<section className={styles.block}><h2>Product overview</h2><p className={styles.editorialCopy}>{content.description}</p></section>}
 {content.specifications.length>0&&<section className={styles.block}><h2>Specifications</h2><dl className={styles.editorialSpecs}>{content.specifications.map((s,i)=><div key={i}><dt>{s.label}</dt><dd>{s.value}</dd></div>)}</dl></section>}
 {content.installation_notes&&<section className={styles.block}><h2>Installation guidance</h2><p className={styles.editorialCopy}>{content.installation_notes}</p><p className={styles.muted}>Always follow the vehicle manufacturer's service procedure and confirm exact compatibility.</p></section>}
 {video&&<section className={styles.block}><h2>Product video</h2><a href={video} target="_blank" rel="noopener noreferrer" className={styles.wish}>Watch the approved video</a></section>}
 </>;
}
