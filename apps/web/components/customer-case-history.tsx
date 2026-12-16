"use client";
import {useEffect,useState} from "react";
import Link from "next/link";
import {createWebClient} from "@/lib/supabase";
import {parseCustomerCases,caseStatusLabel,type CaseKind,type CaseSummary} from "@/lib/customer-return-recovery";
import styles from "@/components/account.module.css";

export function CustomerCaseHistory({actor,revision}:{actor:string;revision:number}){
 const [kind,setKind]=useState<CaseKind>("return");
 const [page,setPage]=useState<{updated_at:string;id:string}[]>([]);
 const [refresh,setRefresh]=useState(0);
 const [snapshot,setSnapshot]=useState<{key:string;rows:CaseSummary[]}|null>(null);
 const [failed,setFailed]=useState<string|null>(null);
 const cursor=page.at(-1);
 const key=JSON.stringify([actor,kind,page,revision,refresh]);
 useEffect(()=>{
  const client=createWebClient();
  if(!client){setFailed(key);return;}
  const controller=new AbortController();
  void(async()=>{
   try{
    const {data}=await client.auth.getSession();
    if(controller.signal.aborted||data.session?.user.id!==actor)return;
    const result=await client.rpc("list_gtr_customer_cases",{
     p_kind:kind,p_before_at:cursor?.updated_at,p_before_id:cursor?.id,p_limit:26,
    }).abortSignal(controller.signal);
    if(controller.signal.aborted)return;
    const current=await client.auth.getSession();
    if(controller.signal.aborted||current.data.session?.user.id!==actor)return;
    const rows=result.error?null:parseCustomerCases(result.data,kind);
    if(!rows||rows.length>26){setFailed(key);return;}
    setSnapshot({key,rows});
   }catch{if(!controller.signal.aborted)setFailed(key);}
  })();
  return ()=>controller.abort();
 },[actor,kind,cursor,key]);
 const rows=snapshot?.key===key?snapshot.rows:null;
 const unavailable=failed===key;
 return <section aria-label="Your return and warranty cases">
   <h2>Your return and warranty cases</h2>
   <div className={styles.formActions}>
    <button type="button" className={styles.btnGhost} aria-pressed={kind==="return"} onClick={()=>{setKind("return");setPage([]);}}>Return requests</button>
    <button type="button" className={styles.btnGhost} aria-pressed={kind==="warranty"} onClick={()=>{setKind("warranty");setPage([]);}}>Warranty claims</button>
    <button type="button" className={styles.btnGhost} onClick={()=>{setPage([]);setRefresh(v=>v+1);}}>Refresh cases</button>
   </div>
   {unavailable?<p role="alert">Case history unavailable. Contact support if necessary.</p>:!rows?<p role="status">Loading cases…</p>:rows.length===0?<p>No cases found on this page.</p>:<ul className={styles.list}>
    {rows.slice(0,25).map(row=><li key={row.id}>
     <strong>{caseStatusLabel(row.kind,row.status)}</strong>
     <p>Case reference: <span>{row.id}</span></p>
     <p>Updated <time dateTime={row.updated_at}>{new Date(row.updated_at).toLocaleString()}</time>. <Link href={"/account/orders/"+row.invoice_id}>Open source invoice</Link></p>
    </li>)}
   </ul>}
   <div className={styles.formActions}>
    <button type="button" className={styles.btnGhost} disabled={!page.length} onClick={()=>setPage(p=>p.slice(0,-1))}>Previous cases</button>
    <button type="button" className={styles.btnGhost} disabled={!rows||rows.length<=25} onClick={()=>{if(rows?.[24])setPage(p=>[...p,{updated_at:rows[24].updated_at,id:rows[24].id}]);}}>More cases</button>
   </div>
   <p className={styles.muted}>Warranty coverage, refunds and replacements require staff review. Case status is not proof that funds have been paid.</p>
 </section>;
}
