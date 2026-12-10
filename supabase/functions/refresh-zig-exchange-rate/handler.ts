import { createClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { jsonResponse } from "../_shared/payment_edge.ts";
export const SOURCE = "https://www.rbz.co.zw/index.php/13-daily-exchange-rates";
const NOTE = "RBZ official USD/ZWG interbank midpoint";
const text = (s:string) => s.replace(/<[^>]*>/g, "").replace(/&nbsp;|&#160;|\u00a0/g," ").trim();
export function parseRbz(html:string, today:string) {
  const candidates: {date:string;rate:number}[]=[];
  for(const table of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const rows = [...table[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(r=>[...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c=>text(c[1])));
    let published="", header=false;
    for(const row of rows) {
      const date=row.join(" ").match(/EXCHANGE RATES\s+(\d{1,2})\s*-\s*(\d{1,2})\s*-\s*(\d{4})/i);
      if(date) {published=`${date[3]}-${date[2].padStart(2,"0")}-${date[1].padStart(2,"0")}`;header=false;}
      if(row.map(v=>v.toUpperCase()).join("|")==="CURRENCY|BID|ASK|AVG") header=true;
      if(row[0]?.toUpperCase()!=="USD/ZWG" || !published || !header) continue;
      if(row.length!==4) throw new Error("Unexpected rate columns");
      const values=row.slice(1).map(v=>v.replace(/\s/g,""));
      if(values.some(v=>!/^\d{1,5}\.\d{4}$/.test(v))) throw new Error("Invalid rate format");
      const [bid,ask,rate]=values.map(Number);
      if(!(bid>0 && bid<=rate && rate<=ask && Math.abs(rate-(bid+ask)/2)<=0.000051)) throw new Error("Invalid midpoint");
      const time=Date.parse(published+"T00:00:00Z"), now=Date.parse(today+"T00:00:00Z");
      if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==published||time>now||now-time>7*86400000) throw new Error("Invalid or stale publication date");
      candidates.push({date:published,rate});
    }
  }
  if(!candidates.length || candidates.some(c=>c.date!==candidates[0].date||c.rate!==candidates[0].rate)) throw new Error("Missing or conflicting official quote");
  return candidates[0];
}
export async function handle(req:Request):Promise<Response> {
  if(req.method!=="POST") return jsonResponse({error:"POST required"},405);
  if(!Deno.env.get("WORKER_SHARED_SECRET")?.trim()) return jsonResponse({error:"Worker secret required"},401);
  const denied=assertWorkerSecret(req); if(denied)return denied;
  let quote:{date:string;rate:number};
  try {
    const res=await fetch(SOURCE,{redirect:"error",signal:AbortSignal.timeout(20000),headers:{"Accept":"text/html","Cache-Control":"no-cache"}});
    if(!res.ok || !res.headers.get("content-type")?.includes("text/html")) throw new Error("Source unavailable");
    const html=await res.text(); if(html.length>2_000_000)throw new Error("Source too large");
    const today=new Date(Date.now()+2*3600000).toISOString().slice(0,10);
    quote=parseRbz(html,today);
  } catch {return jsonResponse({stub:false,status:"source_unavailable",updated:false});}
  const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const {data:latest,error}=await db.from("daily_exchange_rates").select("rate_date,rate,notes").eq("currency","ZIG").order("rate_date",{ascending:false}).limit(1).maybeSingle();
  if(error)return jsonResponse({error:"Exchange rate lookup failed"},503);
  if(latest && latest.rate_date>quote.date)return jsonResponse({stub:false,status:"newer_rate_retained",updated:false,date:quote.date,rate:quote.rate});
  if(latest?.rate_date===quote.date && Number(latest.rate)===quote.rate && latest.notes?.startsWith(NOTE))return jsonResponse({stub:false,status:"unchanged",updated:false,...quote});
  const {data:id,error:write}=await db.rpc("set_zig_exchange_rate",{p_rate:quote.rate,p_rate_date:quote.date,p_notes:`${NOTE}; publication ${quote.date}; ${SOURCE}`});
  if(write||!id)return jsonResponse({error:"Exchange rate update not confirmed"},503);
  return jsonResponse({stub:false,status:"updated",updated:true,...quote});
}
