import { createClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { jsonResponse } from "../_shared/payment_edge.ts";
export const SOURCE = "https://www.rbz.co.zw/index.php/13-daily-exchange-rates";
export const BANK_SOURCE = "https://www.idbz.co.zw/sector-operations/banking/treasury-products/foreign-currency-exchange-rates";
const NOTES = {rbz:"RBZ official USD/ZWG interbank midpoint",idbz:"IDBZ published USD/ZiG midpoint (no newer direct RBZ quote)"};
type Quote={date:string;rate:number;source:"rbz"|"idbz"};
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
export function parseIdbz(html:string,today:string) {
  const candidates:{date:string;rate:number}[]=[];
  const months=["Jan","Feb","Mar","Apr","May","Jun","Jul","Aug","Sep","Oct","Nov","Dec"];
  for(const t of html.matchAll(/<table\b[^>]*>([\s\S]*?)<\/table>/gi)) {
    const caption=t[1].match(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i);
    const d=caption&&text(caption[1]).match(/^(\d{1,2}) ([A-Za-z]{3}) (\d{4})$/);
    if(!d || !months.includes(d[2]))continue;
    const date=`${d[3]}-${String(months.indexOf(d[2])+1).padStart(2,"0")}-${d[1].padStart(2,"0")}`;
    const rows=[...t[1].matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)].map(r=>[...r[1].matchAll(/<t[dh]\b[^>]*>([\s\S]*?)<\/t[dh]>/gi)].map(c=>text(c[1]).replace(/\s+/g," ")));
    if(!rows.some(r=>r.join("|").toLowerCase()==="currency||we buy|we sell|mid rate"))continue;
    for(const row of rows) {
      if(row[0]?.toLowerCase()!=="zimbabwe gold"||row[1]?.toLowerCase()!=="1usd-zig")continue;
      if(row.length!==5||row.slice(2).some(v=>!/^\d{1,5}\.\d{4}$/.test(v)))throw Error("Invalid IDBZ quote columns");
      const [bid,ask,rate]=row.slice(2).map(Number);
      if(!(bid>0&&bid<=rate&&rate<=ask))throw Error("Invalid IDBZ published midpoint");
      const time=Date.parse(date+"T00:00:00Z"), now=Date.parse(today+"T00:00:00Z");
      if(!Number.isFinite(time)||new Date(time).toISOString().slice(0,10)!==date||time>now||now-time>7*86400000)throw Error("Invalid IDBZ publication date");
      candidates.push({date,rate});
    }
  }
  if(!candidates.length||candidates.some(c=>c.date!==candidates[0].date||c.rate!==candidates[0].rate))throw Error("Missing or conflicting IDBZ midpoint");
  return candidates[0];
}
async function getQuote(today:string):Promise<Quote> {
  async function fetchHtml(url:string) {
    const res=await fetch(url,{redirect:"error",signal:AbortSignal.timeout(20000),headers:{"Accept":"text/html","Cache-Control":"no-cache"}});
    if(!res.ok||!res.headers.get("content-type")?.includes("text/html"))throw Error("Source unavailable");
    const html=await res.text();if(html.length>2_000_000)throw Error("Source too large");return html;
  }
  let rbz:Quote|undefined;
  try {rbz={...parseRbz(await fetchHtml(SOURCE),today),source:"rbz"};}catch { /* source fallback */ }
  if(rbz?.date===today)return rbz;
  try {
    const bank:Quote={...parseIdbz(await fetchHtml(BANK_SOURCE),today),source:"idbz"};
    if(!rbz || bank.date>rbz.date)return bank;
  } catch { /* retain valid direct quote, if available */ }
  if(rbz)return rbz;
  throw Error("No validated dated source");
}
export async function handle(req:Request):Promise<Response> {
  if(req.method!=="POST") return jsonResponse({error:"POST required"},405);
  if(!Deno.env.get("WORKER_SHARED_SECRET")?.trim()) return jsonResponse({error:"Worker secret required"},401);
  const denied=assertWorkerSecret(req); if(denied)return denied;
  let quote:Quote;
  try {quote=await getQuote(new Date(Date.now()+2*3600000).toISOString().slice(0,10));}
  catch {return jsonResponse({stub:false,status:"source_unavailable",updated:false});}
  const note=NOTES[quote.source];
  const sourceUrl=quote.source==="rbz"?SOURCE:BANK_SOURCE;
  const db=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
  const {data:latest,error}=await db.from("daily_exchange_rates").select("rate_date,rate,notes").eq("currency","ZIG").order("rate_date",{ascending:false}).limit(1).maybeSingle();
  if(error)return jsonResponse({error:"Exchange rate lookup failed"},503);
  if(latest && latest.rate_date>quote.date)return jsonResponse({stub:false,status:"newer_rate_retained",updated:false,date:quote.date,rate:quote.rate,source:quote.source});
  if(quote.source==="idbz" && latest?.rate_date===quote.date && latest.notes?.startsWith(NOTES.rbz))return jsonResponse({stub:false,status:"newer_rate_retained",updated:false,date:latest.rate_date,rate:Number(latest.rate),source:"rbz"});
  if(latest?.rate_date===quote.date && Number(latest.rate)===quote.rate && latest.notes?.startsWith(note))return jsonResponse({stub:false,status:"unchanged",updated:false,...quote});
  const {data:id,error:write}=await db.rpc("set_zig_exchange_rate",{p_rate:quote.rate,p_rate_date:quote.date,p_notes:`${note}; publication ${quote.date}; ${sourceUrl}`});
  if(write||!id)return jsonResponse({error:"Exchange rate update not confirmed"},503);
  return jsonResponse({stub:false,status:"updated",updated:true,...quote});
}
