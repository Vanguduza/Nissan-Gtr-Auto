import { SmsGatewayError } from "../_shared/sms_gateway.ts";
import { EmailSendError } from "../_shared/email_send.ts";
import { WhatsAppCloudError } from "../_shared/whatsapp_cloud.ts";
export type OutboxRow = {id:string;document_id:string;channel:"sms"|"email"|"whatsapp";recipient:string;summary_body:string;download_url:string|null;pdf_storage_path:string|null;attempt_count:number};
type Rpc=(name:string,args:Record<string,unknown>)=>PromiseLike<{data:unknown;error:unknown}>;
type Result={messageId:string|null};
type Available={sms:boolean;email:boolean;whatsapp:boolean};
type Sender=(row:OutboxRow)=>Promise<Result>;
export class ReceiptNotSubmitted extends Error {}
const rejectedStatuses=new Set([400,401,403,404,422,429]);
function rejected(error:unknown){
  return error instanceof ReceiptNotSubmitted || ((error instanceof SmsGatewayError || error instanceof EmailSendError || error instanceof WhatsAppCloudError) && typeof error.status==="number" && rejectedStatuses.has(error.status));
}
export async function drainReceiptChannels(rpc:Rpc,available:Available,send:Sender,limit:number,now=()=>Date.now()){
  const started=now();let processed=0,sent=0,declined=0,uncertain=0;
  while(processed<limit && now()-started<90_000){
    const claim=await rpc("claim_receipt_outbox_batch_v2",{p_limit:1,p_sms:available.sms,p_email:available.email,p_whatsapp:available.whatsapp});
    if(claim.error||!Array.isArray(claim.data)||claim.data.length>1)throw Error("Receipt claim not confirmed");
    if(!claim.data.length)break;
    const row=claim.data[0] as OutboxRow;
    if(!row||typeof row.id!=="string"||!Number.isInteger(row.attempt_count)||row.attempt_count<1||!Object.hasOwn(available,row.channel)||!available[row.channel]||!row.pdf_storage_path||!row.download_url)throw Error("Invalid receipt claim; reconcile before retry");
    processed++;
    let disposition:"submitted"|"rejected"|"uncertain"="uncertain",messageId:string|null=null,reason:string|null="Provider submission not confirmed";
    try{
      const result=await send(row);
      if(typeof result.messageId==="string"&&result.messageId.trim()&&result.messageId.length<=512){disposition="submitted";messageId=result.messageId;reason=null;}
    }catch(error){if(rejected(error)){disposition="rejected";reason="Provider rejected or submission not attempted";}}
    const finish=await rpc("finish_receipt_outbox_attempt",{p_id:row.id,p_attempt:row.attempt_count,p_disposition:disposition,p_provider_message_id:messageId,p_error:reason});
    if(finish.error||finish.data!==true)throw Error("Receipt completion not confirmed; reconcile before retry");
    if(disposition==="submitted")sent++;else if(disposition==="rejected")declined++;else uncertain++;
  }
  return {processed,sent,failed:declined+uncertain,rejected:declined,uncertain,stubbed:0};
}
