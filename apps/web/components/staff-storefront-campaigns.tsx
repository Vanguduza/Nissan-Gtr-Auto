"use client";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient,type Campaign} from "@/lib/storefront-growth";
import styles from "./account.module.css";
function localDate(s?:string){if(!s)return "";const d=new Date(s);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);}
export function StaffStorefrontCampaigns({stockId}:{stockId:string|null}){
 const [rows,setRows]=useState<Campaign[]>([]);const [message,setMessage]=useState("");const [busy,setBusy]=useState(false);
 const [id,setId]=useState<string|null>(null);const [title,setTitle]=useState("");const [subtitle,setSubtitle]=useState("");const [model,setModel]=useState("");const [start,setStart]=useState("");const [end,setEnd]=useState("");const [order,setOrder]=useState(0);const [enabled,setEnabled]=useState(true);const [editingStock,setEditingStock]=useState<string|null>(null);
 async function refresh(){const c=createWebClient();if(!c)return;const r=await growthClient(c).rpc("list_staff_storefront_campaigns");if(r.error)setMessage(r.error.message);else setRows(Array.isArray(r.data)?r.data as Campaign[]:[]);}
 useEffect(()=>{void refresh()},[]);
 async function save(e:React.FormEvent){e.preventDefault();if(!editingStock&&!stockId)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Unavailable");const r=await growthClient(c).rpc("save_staff_storefront_campaign",{p_id:id,p_title:title,p_subtitle:subtitle,p_stock_item_id:editingStock??stockId,p_model:model||null,p_start:new Date(start).toISOString(),p_end:new Date(end).toISOString(),p_order:order,p_enabled:enabled});if(r.error)throw new Error(r.error.message);await refresh();setMessage("Campaign saved");}catch(e){setMessage(e instanceof Error?e.message:"Unable to save campaign")}finally{setBusy(false)}}
 function edit(c:Campaign){setId(c.id);setTitle(c.title);setSubtitle(c.subtitle);setModel(c.target_model??"");setStart(localDate(c.starts_at));setEnd(localDate(c.ends_at));setOrder(c.display_order??0);setEnabled(c.enabled??true);setEditingStock(c.stock_item_id);}
 return <section className={styles.pageBody}><h2>Scheduled storefront campaigns</h2><p className={styles.muted}>Choose a stocked product above, set the campaign period and optionally target a Nissan model. Only saleable products appear publicly.</p>
 <ul>{rows.map(row=><li key={row.id}>{row.title} · {row.enabled?"Enabled":"Disabled"} <button type="button" onClick={()=>edit(row)}>Edit</button></li>)}</ul>
 <form className={styles.form} onSubmit={save}>
 <button type="button" onClick={()=>{setId(null);setEditingStock(null);setTitle("");setSubtitle("");setModel("");setStart("");setEnd("");setEnabled(true)}}>New campaign for selected product</button>
 <label className={styles.field}>Title<input required maxLength={80} value={title} onChange={e=>setTitle(e.target.value)}/></label>
 <label className={styles.field}>Subtitle<input maxLength={160} value={subtitle} onChange={e=>setSubtitle(e.target.value)}/></label>
 <label className={styles.field}>Target model (optional exact model name)<input maxLength={80} value={model} onChange={e=>setModel(e.target.value)}/></label>
 <label className={styles.field}>Starts<input type="datetime-local" required value={start} onChange={e=>setStart(e.target.value)}/></label><label className={styles.field}>Ends<input type="datetime-local" required value={end} onChange={e=>setEnd(e.target.value)}/></label>
 <label className={styles.field}>Display order<input type="number" min={0} max={999} value={order} onChange={e=>setOrder(Number(e.target.value))}/></label>
 <label><input type="checkbox" checked={enabled} onChange={e=>setEnabled(e.target.checked)}/> Enabled</label>
 <button className={styles.btn} disabled={busy||(!editingStock&&!stockId)}>Save campaign</button></form>
 {message&&<p role="status">{message}</p>}</section>;
}
