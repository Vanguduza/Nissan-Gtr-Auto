"use client";
import Link from "next/link";
import { useEffect, useState } from "react";
import { useStaffAuth } from "@/components/staff-auth-context";
import { createWebClient } from "@/lib/supabase";
import { overviewDateBounds, overviewDefaultDates } from "@/lib/staff-overview";
import styles from "@/components/account.module.css";
import { SpecialistFollowup } from "./specialist-followup";
import { record } from "@/lib/warehouse-report";
import { SpecialistAiReport } from "./specialist-ai-report";
import { BiExplorer } from "./bi-explorer";

const skills = [
  ["business", "Business intelligence", "Growth, profitability and operations", ["admin","finance"], ["analytics"]],
  ["marketing", "Marketing & CRM", "Customer segments and retention", ["admin","finance","sales"], ["crm"]],
  ["finance", "Finance", "Margins, expense categories and receivables", ["admin","finance"], ["finance"]],
  ["hr", "Human resources", "Workforce status and attendance", ["admin","hr"], ["hr"]],
  ["sales", "Sales", "Revenue, order volume and trends", ["admin","finance","sales"], ["analytics","finance"]],
  ["items", "Item performance", "Product sales and top performers", ["admin","finance","sales"], ["analytics","finance"]],
  ["stock", "Stock management", "Stockouts, reorder risks and quarantine", ["admin","finance","sales","warehouse"], ["warehouse"]],
  ["procurement", "Procurement", "Quotation and purchasing pipeline", ["admin","finance","warehouse"], ["procurement"]],
  ["logistics", "Logistics", "Delivery pipeline and fulfilment", ["admin","warehouse","sales","dispatcher"], ["logistics"]],
  ["fleet", "Fleet", "Fleet availability and status", ["admin","warehouse","dispatcher"], ["fleet"]],
] as const;
type Skill = typeof skills[number][0];
type Result = { evidence: unknown; narrative: string | null; report?: unknown; analysis?: unknown; model?: string | null; error: string | null };
type Rpc = { rpc(name: string, args?: Record<string,unknown>): PromiseLike<{ data: unknown; error: { message: string } | null }> };
export function StaffIntelligence() {
  const staff = useStaffAuth();
  const [selected, setSelected] = useState<Skill | null>(null);
  const [from, setFrom] = useState(() => overviewDefaultDates().from);
  const [to, setTo] = useState(() => overviewDefaultDates().to);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const admin = staff?.roles.includes("admin");
  const visible = skills.filter((s) => admin || (staff && s[3].some((r) => staff.roles.includes(r)) && (!staff.moduleAccess?.length || s[4].some((m) => staff.moduleAccess?.includes(m)))));
  async function analyze(includeNarrative: boolean) {
    if (!selected || busy) return;
    setBusy(true); setResult(null); setMessage(null);
    try {
      const range = overviewDateBounds(from, to);
      if (!range.ok) throw new Error(range.error);
      const client = createWebClient();
      if (!client) throw new Error("Not connected.");
      if (!includeNarrative) {
        const { data, error } = await (client as unknown as Rpc).rpc("get_staff_ai_skill_analysis_data", { p_skill: selected, p_from: range.data.from, p_to: range.data.to });
        if (error) throw new Error(error.message);
        setResult({ evidence: data, narrative: null, error: null }); return;
      }
      const { data, error } = await client.functions.invoke("analytics-insights", { body: { skill: selected, ...range.data, include_narrative: true } });
      const response = (error as { context?: Response } | null)?.context;
      const payload = response instanceof Response ? await response.json().catch(() => null) : data;
      if (!payload || !("evidence" in payload)) throw new Error("Analysis unavailable or permission denied.");
      setResult(payload as Result);
    } catch (e) { setMessage(e instanceof Error ? e.message : "Analysis failed."); }
    finally { setBusy(false); }
  }
  const explorerRange=overviewDateBounds(from,to);
  return <div className={styles.pageBody}>
    <p className={styles.lede}>Choose a specialist and reporting period. Each specialist runs its own verified calculations on permitted business data. Custom questions select supported evidence queries; review evidence limits before acting.</p>
    {admin ? <p><Link href="/staff/intelligence/settings">AI provider settings</Link></p> : null}
    <div style={{ display:"grid", gridTemplateColumns:"repeat(auto-fit,minmax(min(210px,100%),1fr))", gap:12 }}>
      {visible.map(([id,label,description]) => <button type="button" key={id} disabled={busy} aria-pressed={selected===id} onClick={() => {setSelected(id);setResult(null);setMessage(null);}} className={styles.btnGhost} style={{display:"grid",gap:8,textAlign:"left",padding:16,borderColor:selected===id?"#bc1636":undefined}}><strong>{label}</strong><span>{description}</span></button>)}
    </div>
    <fieldset className={styles.fieldset} disabled={busy}>
      <legend className={styles.legend}>Report period</legend>
      <div className={styles.formGrid}>
        <label className={styles.field}>From<input type="date" value={from} onChange={e=>{setFrom(e.target.value);setResult(null);}} /></label>
        <label className={styles.field}>To<input type="date" value={to} onChange={e=>{setTo(e.target.value);setResult(null);}} /></label>
      </div>
      <div className={styles.formActions}>
        <button className={styles.btnGhost} type="button" disabled={!selected||busy} onClick={()=>void analyze(false)}>Load evidence</button>
        <button className={styles.btn} type="button" disabled={!selected||busy} onClick={()=>void analyze(true)}>{busy?"Working…":"Run specialist analysis"}</button>
      </div>
    </fieldset>
    {message?<p role="alert">{message}</p>:null}
    {selected&&explorerRange.ok?<BiExplorer key={`${selected}-${from}-${to}`} scope={selected} from={explorerRange.data.from} to={explorerRange.data.to}/>:null}
    {result?<section className={styles.panel}><h2>Specialist findings</h2>
      {result.error?<p role="status">AI analysis unavailable ({result.error}). The verified figures are still available.</p>:null}
      {selected?<SpecialistAiReport skill={selected} evidence={result.evidence} report={result.report} analysis={result.analysis} model={result.model}/>:null}
      {selected&&typeof record(result.evidence).from==="string"&&typeof record(result.evidence).to==="string"?<SpecialistFollowup key={`${selected}-${from}-${to}`} scope={selected} showExplorer={false} from={String(record(result.evidence).from)} to={String(record(result.evidence).to)}/>:null}
    </section>:null}
  </div>;
}

type Provider = "gemini"|"openai"|"openrouter";
type Status = { configured: boolean; provider: Provider | null; model: string | null; updated_at: string | null };
export function AiProviderSettings() {
  const [status,setStatus] = useState<Status|null>(null);
  const [provider,setProvider] = useState<Provider>("gemini");
  const [model,setModel] = useState("");
  const [key,setKey] = useState("");
  const [busy,setBusy] = useState(false);
  const [message,setMessage] = useState("");
  useEffect(()=>{
    let cancelled=false;
    const client=createWebClient();
    if(!client){setMessage("Not connected.");return;}
    void Promise.resolve((client as unknown as Rpc).rpc("get_ai_provider_status")).then(({data,error})=>{
      if(cancelled)return;
      if(error){setMessage(error.message);return;}
      const s=data as Status;setStatus(s);if(s.provider)setProvider(s.provider);if(s.model)setModel(s.model);
    }).catch(()=>{if(!cancelled)setMessage("Settings unavailable.");});
    return()=>{cancelled=true;};
  },[]);
  async function save(e: React.FormEvent) {
    e.preventDefault();if(busy||!status)return;
    setBusy(true);setMessage("");
    try {
      const client=createWebClient();if(!client)throw new Error("Not connected.");
      const {data,error}=await (client as unknown as Rpc).rpc("configure_ai_provider",{p_provider:provider,p_model:model.trim(),p_api_key:key.trim()||null});
      if(error)throw new Error("Provider configuration was not saved. Check the selected provider, model and key.");
      setStatus(data as Status);setMessage("Configuration saved. Ask a custom specialist question to verify language-model routing.");
    }catch(e){setMessage(e instanceof Error?e.message:"Unable to save.");}
    finally{setKey("");setBusy(false);}
  }
  return <div className={styles.pageBody}>
    <Link href="/staff/intelligence">← AI Intelligence</Link>
    <p className={styles.lede}>The configured key is encrypted in the database Vault. Saved credentials cannot be displayed. Changing providers requires a new key. Provider requests send permitted analysis data to the selected service; provider charges and data terms apply.</p>
    <p role="status">{status?.configured?"API key configured (hidden)":status?"No saved key. Existing server configuration may still be used.":"Loading configuration…"}</p>
    <form className={styles.form} onSubmit={save} autoComplete="off">
      <fieldset className={styles.fieldset} disabled={busy||!status}>
        <legend className={styles.legend}>Model provider</legend>
        <label className={styles.field}>Provider<select value={provider} onChange={e=>{setProvider(e.target.value as Provider);setModel("");setKey("");}}><option value="gemini">Google Gemini</option><option value="openai">OpenAI</option><option value="openrouter">OpenRouter</option></select></label>
        <label className={styles.field}>Model identifier<input required maxLength={160} value={model} onChange={e=>setModel(e.target.value)} placeholder="Exact model ID from your provider" /></label>
        <label className={styles.field}>API key<input type="password" autoComplete="new-password" required={!status?.configured||status.provider!==provider} value={key} maxLength={4096} onChange={e=>setKey(e.target.value)} placeholder={status?.configured?"Leave blank to keep the current key":"Enter your provider key"} /></label>
        <button className={styles.btn} disabled={busy} type="submit">{busy?"Saving…":"Save provider settings"}</button>
      </fieldset>
    </form>
    {message?<p role="status">{message}</p>:null}
  </div>;
}
