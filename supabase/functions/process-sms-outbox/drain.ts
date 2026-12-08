import { SmsGatewayError } from "../_shared/sms_gateway.ts";
import { WhatsAppCloudError } from "../_shared/whatsapp_cloud.ts";
export type Channel="sms"|"whatsapp";
export type OutboxRow={id:string;phone_e164:string;body:string;channel:string;attempt_count:number};
type Result={messageId:string|null};
type Sender=(row:OutboxRow)=>Promise<Result>;
type Rpc=(name:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
type Outcome={disposition:"submitted"|"rejected"|"uncertain";channel:Channel|null;messageId:string|null;reason:string|null};
const rejected=new Set([400,401,403,404,422,429]);
function explicitRejection(error:unknown):boolean {
  return (error instanceof SmsGatewayError || error instanceof WhatsAppCloudError) &&
    typeof error.status==="number" && rejected.has(error.status);
}
async function sendOne(channel:Channel,send:Sender,row:OutboxRow):Promise<Outcome>{
  try {
    const result=await send(row);
    if(typeof result.messageId!=="string" || !result.messageId.trim() || result.messageId.length>512)
      return {disposition:"uncertain",channel:null,messageId:null,reason:"Missing provider submission receipt; reconciliation required"};
    return {disposition:"submitted",channel,messageId:result.messageId,reason:null};
  } catch(error) {
    if(explicitRejection(error))return {disposition:"rejected",channel:null,messageId:null,reason:"Provider rejected submission"};
    return {disposition:"uncertain",channel:null,messageId:null,reason:"Unknown provider submission; reconciliation required"};
  }
}
export async function deliver(row:OutboxRow,sms:Sender|null,wa:Sender|null):Promise<Outcome>{
  if(row.channel==="whatsapp" && wa){
    const result=await sendOne("whatsapp",wa,row);
    // No cross-channel fallback after a timeout, malformed receipt or unknown provider effect.
    if(result.disposition!=="rejected" || !sms)return result;
  }
  if(sms)return sendOne("sms",sms,row);
  return {disposition:"rejected",channel:null,messageId:null,reason:"Selected channel not configured"};
}
export async function drain(rpc:Rpc,sms:Sender|null,wa:Sender|null,limit:number,now=()=>Date.now()){
  if(!sms&&!wa)throw Error("No configured messaging channel");
  const started=now();
  let claimed=0,sent=0,rejectedCount=0,uncertain=0;
  const errors:{id:string;error:string}[]=[];
  // Claim only one at a time. Avoid stranding an entire preclaimed batch if a
  // provider or database call times out. Bound total time before the next claim.
  while(claimed<limit && now()-started<90_000){
    const {data,error}=await rpc("claim_sms_outbox_batch_v2",{
      p_limit:1,p_sms_available:!!sms,p_whatsapp_available:!!wa,
    });
    if(error || !Array.isArray(data) || data.length>1)throw Error("Outbox claim not confirmed");
    if(!data.length)break;
    const row=data[0] as OutboxRow;
    if(!row || typeof row.id!=="string" || !Number.isInteger(row.attempt_count) || row.attempt_count<1 ||
       !["sms","whatsapp"].includes(row.channel) || typeof row.phone_e164!=="string" || typeof row.body!=="string")
      throw Error("Invalid claimed outbox row; reconciliation required");
    claimed++;
    const outcome=await deliver(row,sms,wa);
    const completion=await rpc("finish_sms_outbox_attempt",{
      p_id:row.id,p_attempt:row.attempt_count,p_disposition:outcome.disposition,
      p_channel:outcome.channel,p_provider_message_id:outcome.messageId,p_error:outcome.reason,
    });
    // Never issue a second failure completion after a possibly committed success.
    if(completion.error || completion.data!==true)throw Error("Outbox completion not confirmed; reconciliation required");
    if(outcome.disposition==="submitted")sent++;
    else {
      if(outcome.disposition==="rejected")rejectedCount++;else uncertain++;
      errors.push({id:row.id,error:outcome.reason!});
    }
  }
  return {claimed,sent,failed:rejectedCount+uncertain,rejected:rejectedCount,uncertain,stub:false,
    errors:errors.length?errors:undefined};
}

