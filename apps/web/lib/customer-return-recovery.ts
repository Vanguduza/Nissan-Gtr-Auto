import {chatWriteFingerprint,readPendingChatWrite,savePendingChatWrite,clearPendingChatWrite,type PendingChatWrite} from "./chat-pending.ts";
export type ReturnLine={sales_invoice_line_id:string;qty:number};
const uuid=/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;
export function normalizeReturnLines(lines:ReturnLine[]):ReturnLine[]|null{
 if(lines.length<1||lines.length>50)return null;
 const seen=new Set<string>(),out:ReturnLine[]=[];
 for(const line of lines){
  const id=line.sales_invoice_line_id.toLowerCase(),qty=line.qty;
  if(!uuid.test(id)||seen.has(id)||!Number.isFinite(qty)||qty<=0||qty>1e9||Math.abs(qty*1000-Math.round(qty*1000))>1e-6)return null;
  seen.add(id);out.push({sales_invoice_line_id:id,qty:Math.round(qty*1000)/1000});
 }
 return out.sort((a,b)=>a.sales_invoice_line_id.localeCompare(b.sales_invoice_line_id));
}
export function returnPendingKey(actor:string){
 return uuid.test(actor)?"gtr.return.pending.v1:"+actor.toLowerCase():null;
}
export async function returnFingerprint(requestId:string,invoiceId:string,lines:ReturnLine[]){
 const canonical=normalizeReturnLines(lines);
 if(!uuid.test(invoiceId)||!uuid.test(requestId)||!canonical)throw Error("Invalid return draft");
 return chatWriteFingerprint(requestId,JSON.stringify({invoice:invoiceId.toLowerCase(),lines:canonical}));
}
export function loadReturnPending(storage:Pick<Storage,"getItem">,actor:string):PendingChatWrite|null{
 const key=returnPendingKey(actor);if(!key)throw Error("Invalid account");
 const raw=storage.getItem(key);
 const pending=readPendingChatWrite(storage,key);
 if(raw&&!pending)throw Error("Retry metadata unavailable");
 return pending;
}
export function saveReturnPending(storage:Pick<Storage,"getItem"|"setItem">,actor:string,pending:PendingChatWrite){
 const key=returnPendingKey(actor);if(!key||!savePendingChatWrite(storage,key,pending))throw Error("Retry metadata unavailable");
 const verified=loadReturnPending(storage,actor);
 if(verified?.requestId!==pending.requestId||verified.fingerprint!==pending.fingerprint)throw Error("Retry metadata unavailable");
}
export function clearReturnPending(storage:Pick<Storage,"getItem"|"removeItem">,actor:string,id:string){
 const key=returnPendingKey(actor);if(!key)throw Error("Invalid account");
 clearPendingChatWrite(storage,key,id);
 if(loadReturnPending(storage,actor)?.requestId===id)throw Error("Retry metadata could not be cleared");
}
export type CaseKind="return"|"warranty";
export type CaseSummary={id:string;kind:CaseKind;status:string;updated_at:string;invoice_id:string};
const labels={
 return:{requested:"Requested — awaiting staff review",approved:"Approved — awaiting receipt",rejected:"Rejected",received:"Received",refund_pending:"Refund pending",completed:"Completed",cancelled:"Cancelled"},
 warranty:{open:"Open — awaiting review",approved:"Approved",rejected:"Rejected",closed:"Closed"},
} as const;
export function caseStatusLabel(kind:CaseKind,status:string):string|null{
 const map:Record<string,string>=labels[kind];return Object.hasOwn(map,status)?map[status]:null;
}
export function parseCustomerCases(raw:unknown,kind:CaseKind):CaseSummary[]|null{
 if(!Array.isArray(raw)||raw.length>50)return null;
 const seen=new Set<string>(),out:CaseSummary[]=[];
 for(const r of raw){
  if(!r||r.kind!==kind||typeof r.id!=="string"||!uuid.test(r.id)||seen.has(r.id)||typeof r.invoice_id!=="string"||!uuid.test(r.invoice_id)||
     typeof r.status!=="string"||!caseStatusLabel(kind,r.status)||typeof r.updated_at!=="string"||!Number.isFinite(Date.parse(r.updated_at)))return null;
  seen.add(r.id);out.push({id:r.id,kind,status:r.status,invoice_id:r.invoice_id,updated_at:r.updated_at});
 }
 return out;
}
