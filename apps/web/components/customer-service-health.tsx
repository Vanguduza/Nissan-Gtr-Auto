"use client";
import {useEffect,useState} from "react";
import {useStaffAuth} from "@/components/staff-auth-context";
import {createWebClient} from "@/lib/supabase";
import {firstPartyMetrics,whatsappMetrics,parseServiceHealth,formatMedianReply} from "@/lib/service-health";
import styles from "@/components/chat.module.css";

export function CustomerServiceHealth({includeWhatsapp=false}:{includeWhatsapp?:boolean}){
 const actor=useStaffAuth()?.userId;
 const [version,setVersion]=useState(0);
 const [snapshot,setSnapshot]=useState<{actor:string;version:number;includeWhatsapp:boolean;health:NonNullable<ReturnType<typeof parseServiceHealth>>}|null>(null);
 const [failed,setFailed]=useState<{actor:string;version:number;includeWhatsapp:boolean}|null>(null);
 useEffect(()=>{
  const client=createWebClient();
  if(!client||!actor)return;
  const controller=new AbortController();
  void (async()=>{
   try{
    const result=await client.rpc("get_gtr_customer_service_health",{p_include_whatsapp:includeWhatsapp}).abortSignal(controller.signal);
    if(controller.signal.aborted)return;
    const health=result.error?null:parseServiceHealth(result.data,includeWhatsapp);
    if(!health){setFailed({actor,version,includeWhatsapp});return;}
    setSnapshot({actor,version,includeWhatsapp,health});
   }catch{if(!controller.signal.aborted)setFailed({actor,version,includeWhatsapp});}
  })();
  return ()=>controller.abort();
 },[actor,includeWhatsapp,version]);
 if(!actor)return null;
 const health=snapshot?.actor===actor&&snapshot.version===version&&snapshot.includeWhatsapp===includeWhatsapp?snapshot.health:null;
 const unavailable=failed?.actor===actor&&failed.version===version&&failed.includeWhatsapp===includeWhatsapp;
 const busy=!health&&!unavailable;
 return <section aria-label="Customer service health" className={styles.serviceHealth}>
  <div className={styles.serviceHealthHead}><h2>Customer service health</h2>
   <button type="button" className={styles.actionBtn} disabled={busy} onClick={()=>setVersion(v=>v+1)}>Refresh service metrics</button>
  </div>
  {busy&&<p role="status">Loading service metrics…</p>}
  {unavailable&&<p role="alert">Service metrics unavailable. No counts have been inferred.</p>}
  {health&&<>
   <p className={styles.muted}>Checked <time dateTime={health.checkedAt}>{new Date(health.checkedAt).toLocaleString("en-ZW",{timeZone:"Africa/Harare"})}</time> Harare time. Counts reflect your authorized view.</p>
   <h3>Website and app conversations</h3>
   <dl className={styles.serviceMetrics}>{firstPartyMetrics.map(([id,label])=><div key={id}><dt>{label}</dt><dd>{health.firstParty[id]}</dd></div>)}</dl>
   <p className={styles.muted}>Waiting means the latest customer message is later than the latest staff reply. This is not a read-receipt or response-time SLA measurement.</p>
   <h3>First staff response history</h3>
   {health.responseHistory?<div>
    {([["Last 7 days",health.responseHistory.sevenDays],["Last 30 days",health.responseHistory.thirtyDays]] as const).map(([label,cohort])=><div key={label}>
     <h4>{label}</h4>
     <dl className={styles.serviceMetrics}>
      <div><dt>Threads opened</dt><dd>{cohort.openedThreads}</dd></div>
      <div><dt>With a customer message</dt><dd>{cohort.customerThreads}</dd></div>
      <div><dt>With a first staff reply</dt><dd>{cohort.repliedThreads}</dd></div>
      <div><dt>No staff reply recorded</dt><dd>{cohort.customerThreads-cohort.repliedThreads}</dd></div>
      <div><dt>Median first reply time</dt><dd>{formatMedianReply(cohort.medianReplySeconds)}</dd></div>
     </dl>
    </div>)}
    <p className={styles.muted}>Includes accessible threads opened within each period. Time runs from the first customer message to the first recorded staff reply after it; the median excludes unanswered threads. This does not measure WhatsApp delivery or read receipts.</p>
   </div>:<p role="status">First response history is unavailable.</p>}
   {health.whatsapp&&<>
    <h3>WhatsApp transport and review queue</h3>
    <dl className={styles.serviceMetrics}>{whatsappMetrics.map(([id,label])=><div key={id}><dt>{label}</dt><dd>{health.whatsapp?.[id]}</dd></div>)}</dl>
    <p className={styles.muted}>These are account, message and submission counts, not additional unique customers or proof of live provider connectivity.</p>
   </>}
  </>}
 </section>;
}
