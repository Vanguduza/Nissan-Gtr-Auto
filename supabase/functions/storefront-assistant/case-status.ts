import { userClient } from "../_shared/auth_edge.ts";

const statuses = {
 return: {requested:"Requested — awaiting staff review",approved:"Approved — awaiting receipt",rejected:"Rejected",received:"Received",refund_pending:"Refund pending",completed:"Completed",cancelled:"Cancelled"},
 warranty: {open:"Open — awaiting review",approved:"Approved",rejected:"Rejected",closed:"Closed"},
} as const;
export type CaseKind = keyof typeof statuses;
export async function readOwnedCaseStatus(query:string,kind:CaseKind,token:string){
 const refs=query.match(/\b[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}\b/giu);
 if(refs?.length!==1)return null;
 const id=refs[0].toLowerCase();
 const {data,error}=await userClient(token).rpc("get_gtr_customer_case_status",{p_case_id:id,p_case_kind:kind}).abortSignal(AbortSignal.timeout(4000));
 if(error||!data||typeof data!=="object"||Array.isArray(data))return null;
 const row=data as Record<string,unknown>;
 if(row.id!==id||row.kind!==kind||typeof row.status!=="string"||!Object.hasOwn(statuses[kind],row.status)||
 typeof row.updated_at!=="string"||!Number.isFinite(Date.parse(row.updated_at)))return null;
 const labels:Record<string,string>=statuses[kind];
 return {id,kind,status:labels[row.status],updatedAt:row.updated_at,checkedAt:new Date().toISOString()};
}
