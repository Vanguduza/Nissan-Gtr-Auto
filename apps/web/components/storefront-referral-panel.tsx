"use client";
import {useCallback,useEffect,useState} from "react";
import {createWebClient} from "@/lib/supabase";
import {growthClient} from "@/lib/storefront-growth";
import styles from "./account.module.css";
type Settings={enabled:boolean;referrer_points:number;newcomer_points:number;minimum_usd:number;review_days:number};
type Referral=Settings&{code:string|null;can_claim:boolean;claimed:string|null;pending:number;approved:number};
type Claim={id:string;state:string;referrer_name:string;newcomer_name:string;referrer_points:number;newcomer_points:number;invoice_reference:string|null;eligible:boolean};
async function rpc<T>(name:string,args?:Record<string,unknown>):Promise<T>{
 const client=createWebClient();if(!client)throw new Error("Service unavailable");
 const {data,error}=await growthClient(client).rpc(name,args);if(error)throw new Error(error.message);return data as T;
}
export function StorefrontReferralPanel(){
 const [data,setData]=useState<Referral|null>(null),[message,setMessage]=useState(""),[code,setCode]=useState(""),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{
  const client=createWebClient();if(!client){setData(null);return;}
  const {data:session}=await client.auth.getSession();if(!session.session){setData(null);return;}
  const value=await rpc<Referral|null>("get_my_storefront_referral");
  setData(value&&typeof value.enabled==="boolean"&&!Array.isArray(value)?value:null);
 }catch{setData(null);}},[]);
 useEffect(()=>{void load();const c=createWebClient();if(!c)return;
 const sub=c.auth.onAuthStateChange(()=>{setData(null);window.setTimeout(()=>void load(),0);}).data.subscription;
 return()=>sub.unsubscribe();},[load]);
 if(!data)return null;
 return <section className={styles.pageBody} aria-label="Referral rewards"><h2>Refer a friend</h2>{data.enabled?<><p>Earn {Number(data.referrer_points)} points when a new customer you refer completes their first qualifying paid USD purchase of at least US${Number(data.minimum_usd).toFixed(2)}. {Number(data.newcomer_points)>0?"Your friend can earn "+data.newcomer_points+" points too. ":""}Rewards are subject to finance review{data.review_days>0?" after "+data.review_days+" days":""}.</p>{data.code&&<p><strong>{data.code}</strong>{" "}<button type="button" className={styles.btnGhost} onClick={async()=>{try{await navigator.clipboard.writeText(data.code!);setMessage("Referral code copied.");}catch{setMessage("Select and copy your code.");}}}>Copy referral code</button></p>}{data.can_claim&&<form onSubmit={async e=>{e.preventDefault();setBusy(true);try{await rpc("claim_storefront_referral",{p_code:code});setCode("");setMessage("Referral registered for review after your first qualifying purchase.");await load();}catch(e){setMessage(e instanceof Error?e.message:"Unable to register referral");}finally{setBusy(false);}}}><label>Have a referral code? <input value={code} onChange={e=>setCode(e.target.value.toUpperCase())} minLength={16} maxLength={16} pattern="[A-F0-9]{16}" required /></label>{" "}<button className={styles.btn} disabled={busy}>Register referral</button></form>}</>:<p>The referral programme is not currently accepting new referrals.</p>}<p>Pending referrals: {data.pending} · Approved: {data.approved}{data.claimed?" · Your referral: "+data.claimed:""}</p>{message&&<p role="status">{message}</p>}</section>;
}
export function StaffStorefrontReferralPanel(){
 const [settings,setSettings]=useState<Settings|null>(null),[claims,setClaims]=useState<Claim[]>([]),[message,setMessage]=useState(""),[busy,setBusy]=useState(false);
 const load=useCallback(async()=>{try{const data=await rpc<{settings:Settings;claims:Claim[]}>("get_staff_storefront_referrals");setSettings(data.settings);setClaims(data.claims);}catch{setSettings(null);}},[]);
 useEffect(()=>{void load();},[load]);
 if(!settings)return null;
 async function action(name:string,args:Record<string,unknown>){setBusy(true);setMessage("");try{await rpc(name,args);setMessage("Saved.");await load();}catch(e){setMessage(e instanceof Error?e.message:"Unable to save");}finally{setBusy(false);}}
 return <section className={styles.pageBody} aria-label="Referral programme administration"><h2>Referral programme</h2><p>Configure rewards and approve eligible first purchases. Existing claims retain their original terms. Approval posts rewards to the loyalty ledger; review returns and duplicate identities before approval.</p><form onSubmit={e=>{e.preventDefault();void action("save_staff_storefront_referral_settings",{p_enabled:settings.enabled,p_referrer_points:settings.referrer_points,p_newcomer_points:settings.newcomer_points,p_minimum_usd:settings.minimum_usd,p_review_days:settings.review_days});}}><label><input type="checkbox" checked={settings.enabled} onChange={e=>setSettings({...settings,enabled:e.target.checked})}/> Accept new referrals</label>{([["referrer_points","Referrer reward points",0.01,9999999999],["newcomer_points","New customer reward points",0.01,9999999999],["minimum_usd","Minimum first purchase (USD)",0.01,9999999999],["review_days","Review period (days)",1,365]] as const).map(([key,label,step,max])=><p key={key}><label>{label} <input type="number" min={0} max={max} step={step} required value={settings[key]} onChange={e=>setSettings({...settings,[key]:Number(e.target.value)})}/></label></p>)}<button className={styles.btn} disabled={busy}>Save referral settings</button></form><h3>Referral review</h3>{claims.length===0?<p>No referral claims.</p>:claims.map(c=><div key={c.id}><p><strong>{c.referrer_name} → {c.newcomer_name}</strong> · {c.state} · {c.invoice_reference??"Awaiting first purchase"} · {c.referrer_points} / {c.newcomer_points} points</p>{c.state==="pending"&&<p><button className={styles.btn} disabled={busy||!c.eligible} onClick={()=>void action("review_staff_storefront_referral",{p_id:c.id,p_approve:true})}>Approve reward</button>{" "}<button className={styles.btnGhost} disabled={busy} onClick={()=>void action("review_staff_storefront_referral",{p_id:c.id,p_approve:false})}>Reject</button></p>}</div>)}{message&&<p role="status">{message}</p>}</section>;
}
