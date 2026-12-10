"use client";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient} from "@/lib/storefront-growth";
import styles from "./account.module.css";
type Content={description:string;specifications:{label:string;value:string}[];installation_notes:string;video_url:string|null;published:boolean};
export function StaffStorefrontProductContent({stockId}:{stockId:string}){
 const [description,setDescription]=useState(""),[specs,setSpecs]=useState(""),[notes,setNotes]=useState(""),[video,setVideo]=useState(""),[published,setPublished]=useState(false),[busy,setBusy]=useState(false),[ready,setReady]=useState(false),[message,setMessage]=useState("");
 useEffect(()=>{let active=true;setReady(false);setMessage("");const c=createWebClient();if(c)void growthClient(c).rpc("get_staff_storefront_product_content",{p_stock_item_id:stockId}).then(r=>{if(!active)return;if(r.error){setMessage(r.error.message);return}const data=r.data as Content|null;setDescription(data?.description??"");setSpecs((data?.specifications??[]).map(s=>s.label+": "+s.value).join("\n"));setNotes(data?.installation_notes??"");setVideo(data?.video_url??"");setPublished(data?.published??false);setReady(true)}).catch(()=>{if(active)setMessage("Content unavailable")});return()=>{active=false}},[stockId]);
 async function save(e:React.FormEvent){e.preventDefault();if(busy||!ready)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Shop unavailable");const specifications=specs.split("\n").filter(s=>s.trim()).map(s=>{const i=s.indexOf(":");if(i<1||!s.slice(i+1).trim())throw new Error("Use one specification per line: Label: Value");return {label:s.slice(0,i).trim(),value:s.slice(i+1).trim()}});const r=await growthClient(c).rpc("save_staff_storefront_product_content",{p_stock_item_id:stockId,p_description:description,p_specifications:specifications,p_installation_notes:notes,p_video_url:video||null,p_published:published});if(r.error)throw new Error(r.error.message);setMessage("Product content saved");}catch(e){setMessage(e instanceof Error?e.message:"Unable to save content")}finally{setBusy(false)}}
 return <section className={styles.pageBody}><h2>Public product information</h2><p>Publish verified product details and installation material. Do not enter private costs or restricted EPC data.</p><form className={styles.form} onSubmit={save}>
 <label className={styles.field}>Product overview<textarea rows={4} maxLength={2000} value={description} onChange={e=>setDescription(e.target.value)}/></label>
 <label className={styles.field}>Specifications (one Label: Value per line)<textarea rows={4} maxLength={3900} value={specs} onChange={e=>setSpecs(e.target.value)}/></label>
 <label className={styles.field}>Installation guidance<textarea rows={5} maxLength={3000} value={notes} onChange={e=>setNotes(e.target.value)}/></label>
 <label className={styles.field}>Approved YouTube or Vimeo video link<input type="url" maxLength={300} value={video} onChange={e=>setVideo(e.target.value)}/></label>
 <label><input type="checkbox" checked={published} onChange={e=>setPublished(e.target.checked)}/> Publish public content</label><button className={styles.btn} disabled={busy||!ready}>Save product content</button></form>{message&&<p role="status">{message}</p>}</section>;
}
