"use client";
import Link from "next/link";
import {useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient,type Reminder,type PriceWatch} from "@/lib/storefront-growth";
import styles from "./account.module.css";
export function CustomerServiceAlerts({remindersOnly=false}:{remindersOnly?:boolean}){
 const [reminders,setReminders]=useState<Reminder[]>([]),[watches,setWatches]=useState<PriceWatch[]>([]);
 const [title,setTitle]=useState(""),[due,setDue]=useState(""),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const [signedIn,setSignedIn]=useState(false);
 useEffect(()=>{let active=true;let epoch=0;const c=createWebClient();if(!c)return;
 async function refresh(){const seq=++epoch;setReminders([]);setWatches([]);const {data}=await c!.auth.getSession();if(!active||seq!==epoch)return;setSignedIn(!!data.session);if(!data.session)return;const db=growthClient(c!);const [r,w]=await Promise.all([db.from("customer_service_reminders").select("id,title,due_date,completed").order("due_date",{ascending:true}).limit(100),db.rpc("list_customer_price_watch_status")]);if(!active||seq!==epoch)return;if(r.error||w.error)setMessage("Service and price alerts unavailable");else{setReminders((r.data??[]) as Reminder[]);setWatches((w.data??[]) as PriceWatch[])}}
 const update=()=>void refresh().catch(()=>{if(active)setMessage("Service alerts unavailable")});
 update();window.addEventListener("gtr:service-alerts-changed",update);const sub=c.auth.onAuthStateChange(()=>window.setTimeout(update,0)).data.subscription;
 return()=>{active=false;sub.unsubscribe();window.removeEventListener("gtr:service-alerts-changed",update)};
 },[]);
 async function mutate(action:"create"|"complete"|"remove"|"remove-watch",id?:string){if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Unavailable");const db=growthClient(c);const r=action==="create"?await db.from("customer_service_reminders").insert({title:title.trim(),due_date:due}):action==="complete"?await db.from("customer_service_reminders").update({completed:true}).eq("id",id!):await db.from(action==="remove-watch"?"customer_price_watches":"customer_service_reminders").delete().eq("id",id!);if(r.error)throw new Error(r.error.message);if(action==="create"){setTitle("");setDue("")}window.dispatchEvent(new Event("gtr:service-alerts-changed"));}catch(e){setMessage(e instanceof Error?e.message:"Unable to update alert")}finally{setBusy(false)}}
 const today=new Date().toLocaleDateString("en-CA");
 if(!signedIn)return null;
 return <section className={styles.pageBody}><h2>Service reminders</h2><p>Reminders appear here when due. Set a task and date for your vehicle.</p>
 <form className={styles.form} onSubmit={e=>{e.preventDefault();void mutate("create")}}><label className={styles.field}>Maintenance task<input required maxLength={100} value={title} onChange={e=>setTitle(e.target.value)} placeholder="Navara oil change"/></label><label className={styles.field}>Due date<input type="date" required value={due} onChange={e=>setDue(e.target.value)}/></label><button className={styles.btn} disabled={busy}>Save reminder</button></form>
 <ul>{reminders.map(r=><li key={r.id}>{r.title} · {r.due_date} · <strong>{r.completed?"Completed":r.due_date<=today?"Due":"Upcoming"}</strong> {!r.completed&&<button disabled={busy} onClick={()=>void mutate("complete",r.id)}>Complete</button>} <button disabled={busy} onClick={()=>void mutate("remove",r.id)}>Remove</button></li>)}</ul>
 {!remindersOnly&&<><h2>Price alerts</h2><p>Alerts update against current stocked retail prices when you open this page.</p><ul>{watches.map(w=><li key={w.id}><Link href={"/parts/"+w.stock_item_id}>{w.title}</Link> · Target USD {Number(w.target_usd).toFixed(2)} · {w.current_usd==null?"Unavailable":"Current USD "+Number(w.current_usd).toFixed(2)} {w.triggered&&<strong>Target reached</strong>} <button disabled={busy} onClick={()=>void mutate("remove-watch",w.id)}>Remove</button></li>)}</ul>{watches.length===0&&<p>Set a price target from a product page.</p>}</>}
 {message&&<p role="status">{message}</p>}</section>;
}
export function PriceWatchForm({itemId,price}:{itemId:string;price:number}){
 const [target,setTarget]=useState(String(Math.max(.01,Math.round(price*.9*100)/100))),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 async function save(e:React.FormEvent){e.preventDefault();if(busy)return;setBusy(true);setMessage("");try{const c=createWebClient();if(!c)throw new Error("Unavailable");const {data}=await c.auth.getSession();if(!data.session)throw new Error("Sign in to save a price watch");const db=growthClient(c);const existing=await db.rpc("list_customer_price_watch_status");if(existing.error)throw new Error(existing.error.message);const found=(Array.isArray(existing.data)?existing.data as PriceWatch[]:[]).find(w=>w.stock_item_id===itemId);const r=found?await db.from("customer_price_watches").update({target_usd:Number(target)}).eq("id",found.id):await db.from("customer_price_watches").insert({stock_item_id:itemId,target_usd:Number(target)});if(r.error)throw new Error(r.error.message);setMessage("Price watch saved. Check My Account → Notifications.");}catch(e){setMessage(e instanceof Error?e.message:"Unable to save price watch")}finally{setBusy(false)}}
 return <details><summary>Watch price</summary><form className={styles.form} onSubmit={save}><label className={styles.field}>Target price (USD)<input required type="number" min=".01" max="9999999999" step=".01" value={target} onChange={e=>setTarget(e.target.value)}/></label><button className={styles.btn} disabled={busy}>Save price alert</button></form>{message&&<p role="status">{message}</p>}</details>;
}
