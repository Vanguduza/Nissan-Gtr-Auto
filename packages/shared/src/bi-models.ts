/** Deterministic advisory models. Nothing here creates a business transaction. */
export type Bucket='day'|'week'|'month';
export type ForecastPoint={date:string;value:number};
export type ForecastResult={method:string;observations:number;holdout:number;mae:number;naiveMae:number;points:{date:string;estimate:number;low:number;high:number}[];note:string};
const finite=(n:unknown):n is number=>typeof n==='number'&&Number.isFinite(n);
const mean=(xs:number[])=>xs.reduce((a,b)=>a+b,0)/xs.length;
function dateValid(s:string){return /^\d{4}-\d{2}-\d{2}$/.test(s)&&Number.isFinite(Date.parse(s+'T00:00:00Z'))&&new Date(s+'T00:00:00Z').toISOString().slice(0,10)===s;}
export function nextBucket(date:string,bucket:Bucket){const d=new Date(date+'T00:00:00Z');if(bucket==='month')d.setUTCMonth(d.getUTCMonth()+1);else d.setUTCDate(d.getUTCDate()+(bucket==='week'?7:1));return d.toISOString().slice(0,10);}
function aligned(date:string,bucket:Bucket){const d=new Date(date+'T00:00:00Z');return bucket==='day'||(bucket==='week'&&d.getUTCDay()===1)||(bucket==='month'&&d.getUTCDate()===1);}
function linear(xs:number[]){const n=xs.length,m=(n-1)/2,y=mean(xs);let cov=0,variance=0;for(let i=0;i<n;i++){cov+=(i-m)*(xs[i]-y);variance+=(i-m)**2;}return y+(variance?cov/variance:0)*(n-m);}
export function forecastSeries(input:ForecastPoint[],bucket:Bucket,horizon=6,nonnegative=false):ForecastResult|null{
 if(!Number.isInteger(horizon)||horizon<1||horizon>12||input.length<14||input.length>100||!['day','week','month'].includes(bucket)||input.some(p=>!dateValid(p.date)||!aligned(p.date,bucket)||!finite(p.value)||Math.abs(p.value)>1e12||(nonnegative&&p.value<0)))return null;
 const data=[...input].sort((a,b)=>a.date.localeCompare(b.date));for(let i=1;i<data.length;i++)if(data[i].date!==nextBucket(data[i-1].date,bucket))return null;
 const xs=data.map(p=>p.value),holdout=Math.max(4,Math.ceil(xs.length*.25)),start=xs.length-holdout;
 const candidates:{name:string;predict:(history:number[])=>number}[]=[{name:'Last observed value',predict:h=>h[h.length-1]},{name:'Recent moving average',predict:h=>mean(h.slice(-Math.min(5,h.length)))},{name:'Recent linear trend',predict:h=>linear(h.slice(-12))}];
 const season=bucket==='day'?7:bucket==='month'?12:52;if(start>=2*season)candidates.push({name:bucket==='day'?'Weekly seasonal pattern':bucket==='month'?'Annual seasonal pattern':'Annual weekly pattern',predict:h=>h[h.length-season]});
 const clip=(x:number)=>nonnegative?Math.max(0,x):x;
 const evaluated=candidates.map(c=>{const errors:number[]=[];for(let i=start;i<xs.length;i++)errors.push(Math.abs(clip(c.predict(xs.slice(0,i)))-xs[i]));return {...c,errors,mae:mean(errors)};});
 const naiveMae=evaluated[0].mae;const best=[...evaluated].sort((a,b)=>a.mae-b.mae)[0];const errs=[...best.errors].sort((a,b)=>a-b);const error=errs[Math.ceil(errs.length*.9)-1];
 const future=[...xs];let date=data.at(-1)!.date;const points:ForecastResult['points']=[];for(let i=1;i<=horizon;i++){date=nextBucket(date,bucket);const estimate=clip(best.predict(future));if(!finite(estimate)||Math.abs(estimate)>1e15)return null;future.push(estimate);const spread=error*Math.sqrt(i);points.push({date,estimate,low:clip(estimate-spread),high:estimate+spread});}
 return {method:best.name,observations:xs.length,holdout,mae:best.mae,naiveMae,points,note:'Model selected by rolling one-step absolute error on withheld historical periods. Range uses the 90th percentile of observed errors, widened by square root of horizon; it is a heuristic error band, not a calibrated confidence interval. Missing periods, stockouts, price changes and external events can invalidate extrapolation.'};
}
export type ScenarioInput={units:number;price:number;cost:number;fixedCost:number;discountPct:number;volumeChangePct:number;unitCostChangePct:number;available:number;incoming:number;purchase:number;purchaseUnitCost:number};
export function modelScenario(x:ScenarioInput){
 const ns=Object.values(x);if(ns.some(n=>!finite(n)||Math.abs(n)>1e12)||x.units<0||x.price<0||x.cost<0||x.fixedCost<0||x.discountPct<0||x.discountPct>100||x.volumeChangePct< -100||x.volumeChangePct>10000||x.unitCostChangePct< -100||x.unitCostChangePct>10000||x.available<0||x.incoming<0||x.purchase<0||x.purchaseUnitCost<0)return null;
 const compute=(units:number,price:number,cost:number)=>{const revenue=units*price,variableCost=units*cost,contribution=revenue-variableCost,profit=contribution-x.fixedCost;return {units,price,cost,revenue,variableCost,contribution,profit,margin:revenue>0?100*contribution/revenue:null,breakEvenUnits:price>cost?Math.ceil(x.fixedCost/(price-cost)):null};};
 const baseline=compute(x.units,x.price,x.cost),scenario=compute(x.units*(1+x.volumeChangePct/100),x.price*(1-x.discountPct/100),x.cost*(1+x.unitCostChangePct/100));const supply=x.available+x.incoming+x.purchase;
 return {baseline,scenario,profitChange:scenario.profit-baseline.profit,procurementOutlay:x.purchase*x.purchaseUnitCost,stockRemaining:Math.max(0,supply-scenario.units),stockShortfall:Math.max(0,scenario.units-supply),supply,volumeForBaselineProfit:scenario.price>scenario.cost?Math.max(0,(baseline.profit+x.fixedCost)/(scenario.price-scenario.cost)):null};
}

const object=(v:unknown):Record<string,unknown>=>v&&typeof v==='object'&&!Array.isArray(v)?v as Record<string,unknown>:{};
export function forecastGroups(result:unknown,metric:string,now=new Date()):{bucket:Bucket;series:{label:string;points:ForecastPoint[]}[]}|null {
 const r=object(result),groups=Array.isArray(r.group_by)?r.group_by:[],buckets=groups.filter(g=>g==='day'||g==='week'||g==='month');
 if(r.version!=='bi-v1'||r.snapshot===true||r.comparison===true||r.combined===true||buckets.length!==1||!Array.isArray(r.rows)||r.rows.length!==r.total_groups||r.offset!==0||!Array.isArray(r.having)||r.having.length||!Array.isArray(r.filters)||r.filters.some(f=>['day','week','month'].includes(String(object(f).field))))return null;
 const bucket=buckets[0] as Bucket,def=object(object(r.metric_definitions)[metric]);if(def.reduce!=='sum'||typeof r.from!=='string'||typeof r.to!=='string')return null;
 const from=Date.parse(r.from),to=Date.parse(r.to),today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare',year:'numeric',month:'2-digit',day:'2-digit'}).format(now),cutoff=Math.min(to,Date.parse(today+'T00:00:00+02:00'));
 if(!finite(from)||!finite(to)||cutoff<=from)return null;
 const dimensions=groups.filter(k=>k!==bucket).map(String),series=new Map<string,{label:string;points:ForecastPoint[]}>();
 // Generate all expected complete calendar buckets, not just the ones returned by the database.
 let cursor=new Date(from+7200000).toISOString().slice(0,10);while(!aligned(cursor,bucket))cursor=nextBucket(cursor,'day');if(Date.parse(cursor+'T00:00:00+02:00')<from)cursor=nextBucket(cursor,bucket);
 const expected:string[]=[];while(Date.parse(nextBucket(cursor,bucket)+'T00:00:00+02:00')<=cutoff&&expected.length<=100){expected.push(cursor);cursor=nextBucket(cursor,bucket);}if(expected.length<14||expected.length>100)return null;
 const dates=new Set(expected);
 for(const row of r.rows){const o=object(row),g=object(o.group),v=object(o.values)[metric],date=g[bucket];if(typeof date!=='string'||!dates.has(date))continue;const key=JSON.stringify(dimensions.map(k=>g[k]??null)),label=dimensions.map(k=>String(g[k]??'Unknown')).join(' · ')||'Overall';if(!series.has(key))series.set(key,{label,points:[]});if(finite(v))series.get(key)!.points.push({date,value:v});}
 return {bucket,series:[...series.values()].filter(s=>s.points.length===expected.length&&new Set(s.points.map(p=>p.date)).size===expected.length)};
}

/** Bounded complete Harare month windows. Each RPC remains within the existing 366-day limit. */
export type ForecastHistoryRange={from:string;to:string};
export function monthlyForecastRanges(end:string,months:36|48,now=new Date()):ForecastHistoryRange[]{
 const cutoff=Math.min(Date.parse(end),now.getTime());if(!finite(cutoff)||![36,48].includes(months))return [];
 const local=new Date(cutoff+7200000),y=local.getUTCFullYear(),m=local.getUTCMonth();
 const boundary=(offset:number)=>new Date(Date.UTC(y,m+offset,1)-7200000).toISOString();
 return Array.from({length:months/12},(_,i)=>({from:boundary(-months+i*12),to:boundary(-months+(i+1)*12)}));
}
/** Join only full, contiguous monthly results with matching governed metadata; never infer absent values. */
export function mergeMonthlyForecastHistory(chunks:unknown[],ranges:ForecastHistoryRange[],metric:string):unknown|null{
 if(![3,4].includes(chunks.length)||chunks.length!==ranges.length)return null;
 const first=object(chunks[0]),defs=object(first.metric_definitions),groupBy=first.group_by;
 if(typeof first.dataset!=='string'||!Array.isArray(groupBy)||groupBy.filter(g=>['day','week','month'].includes(String(g))).join(',')!=='month'||object(defs[metric]).reduce!=='sum')return null;
 const rows:Record<string,unknown>[]=[],seen=new Set<string>();
 for(let i=0;i<chunks.length;i++){
  const r=object(chunks[i]),range=ranges[i],from=Date.parse(range.from),to=Date.parse(range.to);
  if(!finite(from)||!finite(to)||to<=from||to-from>366*86400000||(i>0&&Date.parse(ranges[i-1].to)!==from)||r.version!=='bi-v1'||r.dataset!==first.dataset||r.source!==first.source||r.snapshot===true||r.comparison===true||r.combined===true||r.offset!==0||!Array.isArray(r.rows)||r.rows.length!==r.total_groups||r.rows.length>100||!Array.isArray(r.having)||r.having.length||!Array.isArray(r.filters)||r.filters.some(f=>['day','week','month'].includes(String(object(f).field)))||JSON.stringify(r.filters)!==JSON.stringify(first.filters)||JSON.stringify(r.group_by)!==JSON.stringify(groupBy)||JSON.stringify(r.metric_definitions)!==JSON.stringify(defs)||!Array.isArray(r.metrics)||r.metrics.length!==1||r.metrics[0]!==metric||typeof r.from!=='string'||typeof r.to!=='string'||Date.parse(r.from)!==from||Date.parse(r.to)!==to)return null;
  for(const raw of r.rows){const row=object(raw),g=object(row.group),month=g.month;
   if(typeof month!=='string'||!dateValid(month)||!aligned(month,'month')||Date.parse(month+'T00:00:00+02:00')<from||Date.parse(nextBucket(month,'month')+'T00:00:00+02:00')>to)return null;
   const key=JSON.stringify(groupBy.map(k=>g[String(k)]??null));if(seen.has(key))return null;seen.add(key);
   const count=row.source_rows,observed=object(row.observations)[metric],v=object(row.values)[metric];
   rows.push({...row,values:{...object(row.values),[metric]:finite(count)&&count>0&&observed===count&&finite(v)?v:null}});
  }
 }
 return {...first,from:ranges[0].from,to:ranges[ranges.length-1].to,rows,total_groups:rows.length,offset:0};
}
