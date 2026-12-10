export type Row=Record<string,unknown>;
export const rec=(v:unknown):Row=>v&&typeof v==='object'&&!Array.isArray(v)?v as Row:{};
export const rows=(v:unknown):Row[]=>Array.isArray(v)?v.filter(x=>x&&typeof x==='object'&&!Array.isArray(x)) as Row[]:[];
export const num=(v:unknown):number|null=>{if(typeof v!=='number'&&(typeof v!=='string'||!v.trim()))return null;const n=Number(v);return Number.isFinite(n)?n:null;};
export const fmt=(v:unknown):string=>num(v)?.toLocaleString('en-US',{maximumFractionDigits:2})??'not available';
export const label=(v:unknown):string=>typeof v==='string'?v.replace(/[{}<>`\r\n]/g,' ').slice(0,90).trim().replace(/_/g,' '):'not specified';
export const change=(a:unknown,b:unknown):number|null=>{const x=num(a),y=num(b);return x!==null&&y!==null&&y>0?(x-y)/y*100:null;};
export const ratio=(a:unknown,b:unknown):number|null=>{const x=num(a),y=num(b);return x!==null&&y!==null&&y>0?100*x/y:null;};
export function sum(data:Row[],key:string):number|null{const ns=data.map(r=>num(r[key]));return ns.every(n=>n!==null)?ns.reduce<number>((s,n)=>s+(n??0),0):null;}
export function amounts(data:unknown,key:string):string {const r=rows(data);return r.length?r.map(x=>`${label(x.currency)} ${fmt(x[key])}`).join('; '):Array.isArray(data)?'no recorded entries':'not available';}
export function counts(data:unknown,key:string,group:string):string {if(!Array.isArray(data))return 'not available';const r=rows(data);if(!r.length)return 'no recorded entries';const totals=new Map<string,number|null>();for(const x of r){const k=label(x[group]),n=num(x[key]),prior=totals.get(k);totals.set(k,n===null||prior===null?null:(prior??0)+n);}return [...totals].slice(0,8).map(([k,n])=>`${k}: ${fmt(n)}`).join('; ');}

export function largest(data:unknown,key:string):Row|null{return rows(data).filter(r=>num(r[key])!==null).sort((a,b)=>num(b[key])!-num(a[key])!)[0]??null;}
export type Fact={id:string;title:string;section:string;text:string;source:string;keywords:string[];next?:string;limit?:string};
export type SkillModule={version:string;scope:string;facts:(d:Row)=>Fact[]};
export function fact(id:string,title:string,section:string,text:string,source:string,keywords:string[],next?:string,limit?:string):Fact{return{id,title,section,text,source,keywords,next,limit};}
export function deltaText(current:unknown,previous:unknown):string{const p=change(current,previous);return p===null?'Percentage change is unavailable because the previous value is zero or missing.':p===0?'Unchanged from the preceding equal-length period.':`${fmt(Math.abs(p))}% ${p<0?'lower':'higher'} than the preceding equal-length period.`;}
export function reportFromFacts(facts:Fact[],fields:readonly string[]):Record<string,string[]>{return Object.fromEntries(fields.map(field=>{const group=facts.filter(f=>f.section===field);return [field,group.length?group.slice(0,4).map(f=>f.text+(f.limit?' '+f.limit:'')):[ 'The available records do not support a finding in this section.']];}));}
