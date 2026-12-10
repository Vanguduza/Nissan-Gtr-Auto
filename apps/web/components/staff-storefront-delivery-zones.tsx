"use client";
import {useCallback,useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient} from "@/lib/storefront-growth";
import styles from "./account.module.css";
type Zone={id:string|null;city:string;fee_usd:number;min_days:number;max_days:number;enabled:boolean};
const empty:Zone={id:null,city:"",fee_usd:0,min_days:0,max_days:0,enabled:false};
export function StaffStorefrontDeliveryZones(){
 const [rows,setRows]=useState<Zone[]|null>(null),[draft,setDraft]=useState<Zone>(empty),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{const c=createWebClient();if(!c)return;const r=await growthClient(c).rpc("list_staff_storefront_delivery_zones");if(!r.error&&Array.isArray(r.data))setRows(r.data as Zone[]);},[]);
 useEffect(()=>{void load()},[load]);if(!rows)return null;
 return <section className={styles.pageBody} aria-label="Guest delivery policy"><h2>Guest delivery zones</h2><p>Configure actual serviced cities, USD charges and estimated dispatch days after payment. Disabled zones are not offered to guests. The charge is invoiced as a non-stock sales line.</p>{rows.map(z=><p key={z.id}>{z.city} · USD {Number(z.fee_usd).toFixed(2)} · {z.min_days}–{z.max_days} days · {z.enabled?"Enabled":"Disabled"} <button className={styles.btnGhost} onClick={()=>setDraft({...z})}>Edit</button></p>)}<form onSubmit={async e=>{e.preventDefault();if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Unavailable");const r=await growthClient(c).rpc("save_staff_storefront_delivery_zone",{p_id:draft.id,p_city:draft.city,p_fee_usd:draft.fee_usd,p_min_days:draft.min_days,p_max_days:draft.max_days,p_enabled:draft.enabled});if(r.error)throw new Error(r.error.message);setDraft(empty);await load();setMessage("Zone saved.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to save");}finally{setBusy(false);}}}>
 <button type="button" className={styles.btnGhost} onClick={()=>setDraft(empty)}>New zone</button>
 <p><label>City <input value={draft.city} required minLength={2} maxLength={80} onChange={e=>setDraft({...draft,city:e.target.value})}/></label></p>
 <p><label>Delivery fee (USD) <input type="number" min={0} max={9999999999} step=".01" required value={draft.fee_usd} onChange={e=>setDraft({...draft,fee_usd:Number(e.target.value)})}/></label></p>
 <p><label>Earliest dispatch (days) <input type="number" min={0} max={60} required value={draft.min_days} onChange={e=>setDraft({...draft,min_days:Number(e.target.value)})}/></label></p>
 <p><label>Latest dispatch (days) <input type="number" min={draft.min_days} max={60} required value={draft.max_days} onChange={e=>setDraft({...draft,max_days:Number(e.target.value)})}/></label></p>
 <p><label><input type="checkbox" checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/> Offer this delivery zone</label></p><button className={styles.btn} disabled={busy}>Save delivery zone</button></form>{message&&<p role="status">{message}</p>}</section>;
}
