/** Complete Harare calendar days for scheduled reports; no device timezone dependency. */
export function completeHararePeriod(cadence:'daily'|'weekly'|'monthly',now=new Date()):{from:string;to:string}{
 const today=new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare',year:'numeric',month:'2-digit',day:'2-digit'}).format(now);
 const to=new Date(today+'T00:00:00+02:00');const days=cadence==='monthly'?30:cadence==='weekly'?7:1;
 return {from:new Date(to.getTime()-days*86400000).toISOString(),to:to.toISOString()};
}
export function harareDateLabel(value:unknown,exclusiveEnd=false):string{if(typeof value!=='string')return 'Not available';const d=new Date(value);if(!Number.isFinite(d.getTime()))return 'Not available';if(exclusiveEnd)d.setTime(d.getTime()-1);return new Intl.DateTimeFormat('en-CA',{timeZone:'Africa/Harare',year:'numeric',month:'2-digit',day:'2-digit'}).format(d);}
