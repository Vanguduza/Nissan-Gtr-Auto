import { assertEquals, assertRejects } from "jsr:@std/assert@1";
import { drainReceiptChannels, ReceiptNotSubmitted, type OutboxRow } from "./drain.ts";
import { EmailSendError } from "../_shared/email_send.ts";
const row:OutboxRow={id:"synthetic-row",document_id:"synthetic-invoice",channel:"email",recipient:"fixture@example.invalid",summary_body:"QA",download_url:"https://fixture.invalid/receipt",pdf_storage_path:"fixture.pdf",attempt_count:2};
const available={sms:false,email:true,whatsapp:false};
function fixture(completion=true){
  const calls:{name:string;args:Record<string,unknown>}[]=[];let claimed=false;
  const rpc=async(name:string,args:Record<string,unknown>)=>{calls.push({name,args});if(name==="claim_receipt_outbox_batch_v2"){if(claimed)return {data:[],error:null};claimed=true;return {data:[row],error:null};}return {data:completion,error:null};};
  return {calls,rpc};
}
Deno.test("receipt submission requires provider ID and exact claim attempt",async()=>{
 const f=fixture();const result=await drainReceiptChannels(f.rpc,available,async()=>({messageId:"fixture-provider-id"}),5);
 assertEquals(result,{processed:1,sent:1,failed:0,rejected:0,uncertain:0,stubbed:0});
 assertEquals(f.calls[0].args,{p_limit:1,p_sms:false,p_email:true,p_whatsapp:false});
 assertEquals(f.calls[1].args,{p_id:row.id,p_attempt:2,p_disposition:"submitted",p_provider_message_id:"fixture-provider-id",p_error:null});
});
Deno.test("missing provider ID and timeout quarantine rather than resend",async()=>{
 for(const send of [async()=>({messageId:null}),async()=>{throw new Error("timeout");}]){
  const f=fixture();const result=await drainReceiptChannels(f.rpc,available,send,5);
  assertEquals(result.uncertain,1);assertEquals(result.sent,0);assertEquals(f.calls[1].args.p_disposition,"uncertain");
 }
});
Deno.test("explicit rejection and pre-submission failure are retryable",async()=>{
 for(const err of [new EmailSendError("fixture",422),new ReceiptNotSubmitted("fixture")]){
  const f=fixture();const result=await drainReceiptChannels(f.rpc,available,async()=>{throw err;},5);
  assertEquals(result.rejected,1);assertEquals(f.calls[1].args.p_disposition,"rejected");
 }
});
Deno.test("unconfirmed completion stops without a second completion or send",async()=>{
 const f=fixture(false);let sends=0;
 await assertRejects(()=>drainReceiptChannels(f.rpc,available,async()=>{sends++;return {messageId:"fixture"};},5),Error,"completion not confirmed");
 assertEquals(sends,1);assertEquals(f.calls.length,2);
});
