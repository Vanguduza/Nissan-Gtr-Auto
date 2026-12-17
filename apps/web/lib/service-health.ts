export const firstPartyMetrics = [
 ["active_threads","Active threads"], ["unassigned_threads","Unassigned"],
 ["assigned_to_me","Assigned to me"], ["awaiting_staff_reply","Waiting for staff reply"],
 ["opened_24h","Opened in 24h"], ["closed_24h","Closed in 24h"],
] as const;
export const whatsappMetrics = [
 ["configured_accounts","Configured accounts"], ["held_accounts","Held accounts"],
 ["inbound_messages_24h","Inbound messages in 24h"], ["awaiting_draft_24h","Awaiting draft in 24h"],
 ["ready_replies","Ready replies"], ["overdue_replies","Overdue submissions"],
 ["uncertain_replies","Uncertain replies"], ["uncertain_receipts","Uncertain receipts"],
 ["expired_receipt_claims","Expired receipt claims"], ["overdue_receipt_submissions","Overdue receipt submissions"],
] as const;

type MetricKey<T extends readonly (readonly [string,string])[]> = T[number][0];
export type ResponseCohort = {
 openedThreads:number; customerThreads:number; repliedThreads:number; medianReplySeconds:number|null;
};
type ResponseHistory = {sevenDays:ResponseCohort; thirtyDays:ResponseCohort};
type ServiceHealth = {
 checkedAt: string; windowStart: string;
 firstParty: Record<MetricKey<typeof firstPartyMetrics>,number>;
 whatsapp: Record<MetricKey<typeof whatsappMetrics>,number> | null;
 responseHistory: ResponseHistory | null;
};
function counts<T extends readonly (readonly [string,string])[]>(raw:unknown, fields:T):Record<MetricKey<T>,number>|null {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const data=raw as Record<string,unknown>;
 const values:Record<string,number>={};
 for(const [key] of fields){
  const value=data[key];
  if(typeof value!=="number"||!Number.isSafeInteger(value)||value<0)return null;
  values[key]=value;
 }
 return values as Record<MetricKey<T>,number>;
}
function parseCohort(raw:unknown,maxSeconds:number):ResponseCohort|null {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const d=raw as Record<string,unknown>;
 const keys=[["opened_threads",""],["customer_threads",""],["replied_threads",""]] as const;
 const n=counts(d,keys);
 if(!n||n.replied_threads>n.customer_threads||n.customer_threads>n.opened_threads)return null;
 const median=d.median_reply_seconds;
 if(n.replied_threads===0){
  if(median!==null)return null;
 }else if(typeof median!=="number"||!Number.isSafeInteger(median)||median<0||median>maxSeconds)return null;
 return {openedThreads:n.opened_threads,customerThreads:n.customer_threads,repliedThreads:n.replied_threads,medianReplySeconds:median as number|null};
}
function parseResponseHistory(raw:unknown):ResponseHistory|null {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const d=raw as Record<string,unknown>;
 const sevenDays=parseCohort(d.seven_days,7*24*3600);
 const thirtyDays=parseCohort(d.thirty_days,30*24*3600);
 if(!sevenDays||!thirtyDays||sevenDays.openedThreads>thirtyDays.openedThreads||
    sevenDays.customerThreads>thirtyDays.customerThreads||sevenDays.repliedThreads>thirtyDays.repliedThreads)return null;
 return {sevenDays,thirtyDays};
}
export function formatMedianReply(seconds:number|null):string {
 if(seconds===null)return "No replies recorded";
 if(seconds<60)return `${seconds} sec`;
 if(seconds<3600)return `${Math.floor(seconds/60)} min ${seconds%60} sec`;
 if(seconds<86400)return `${Math.floor(seconds/3600)} hr ${Math.floor(seconds%3600/60)} min`;
 return `${Math.floor(seconds/86400)} d ${Math.floor(seconds%86400/3600)} hr`;
}
export function parseServiceHealth(raw:unknown, includeWhatsapp:boolean):ServiceHealth|null {
 if(!raw||typeof raw!=="object"||Array.isArray(raw))return null;
 const data=raw as Record<string,unknown>;
 if(typeof data.checked_at!=="string"||typeof data.window_start!=="string"||
    !Number.isFinite(Date.parse(data.checked_at))||!Number.isFinite(Date.parse(data.window_start))||
    Date.parse(data.window_start)>=Date.parse(data.checked_at))return null;
 const firstParty=counts(data.first_party,firstPartyMetrics);
 const whatsapp=includeWhatsapp?counts(data.whatsapp,whatsappMetrics):null;
 if(!firstParty||(includeWhatsapp&&!whatsapp))return null;
 return {checkedAt:data.checked_at,windowStart:data.window_start,firstParty,whatsapp,responseHistory:parseResponseHistory(data.first_response_history)};
}
