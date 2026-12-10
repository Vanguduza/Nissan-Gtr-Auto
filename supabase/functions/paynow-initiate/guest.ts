import { serviceClient } from "../_shared/auth_edge.ts";
import { defaultWebhookUrl, formatMoney2, initiatePaynowTransaction, jsonResponse } from "../_shared/payment_edge.ts";
const uuid=/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const token=/^[a-f0-9]{64}$/;
const origins=new Set(["https://www.nissangtrauto.co.zw","https://nissangtrauto.co.zw"]);
export function guestPaynowUrl(value:unknown):string|null{
 if(typeof value!=="string"||value.length>2048)return null;
 try{const u=new URL(value);return u.protocol==="https:"&&!u.port&&!u.username&&!u.password&&["www.paynow.co.zw","paynow.co.zw"].includes(u.hostname)?u.href:null;}catch{return null;}
}
export async function guestPaynow(req:Request,body:Record<string,unknown>,integrationId:string|undefined,integrationKey:string|undefined,cors:Record<string,string>):Promise<Response>{
 const reply=(value:unknown,status=200)=>jsonResponse(value,status,{...cors,"Cache-Control":"no-store"});
 const origin=req.headers.get("Origin")??"";
 if(!origins.has(origin))return reply({error:"Guest payment origin unavailable"},403);
 if(Deno.env.get("GUEST_PAYNOW_ENABLED")!=="1"||!integrationId||!integrationKey)return reply({error:"Online guest payment is unavailable"},503);
 if(typeof body.guest_request_id!=="string"||!uuid.test(body.guest_request_id)||typeof body.guest_token!=="string"||!token.test(body.guest_token))return reply({error:"Guest order unavailable"},400);
 const db=serviceClient();
 const {data,error}=await db.rpc("claim_guest_paynow_checkout",{p_request_id:body.guest_request_id,p_token:body.guest_token});
 if(error||!data||typeof data!=="object")return reply({error:"Guest payment reservation unavailable"},400);
 if(data.state==="settled")return reply({state:"settled"});
 if(data.state==="redirect"){const url=guestPaynowUrl(data.checkout_url);return url?reply({state:"redirect",checkout_url:url}):reply({error:"Payment requires review"},409);}
 if(data.state!=="claimed")return reply({state:"pending_review"},409);
 if(typeof data.intent_id!=="string"||!uuid.test(data.intent_id)||typeof data.reference!=="string"||!Number.isFinite(Number(data.amount))||Number(data.amount)<=0)return reply({error:"Payment requires review"},409);
 try{
  const result=await initiatePaynowTransaction({integrationId,integrationKey,reference:data.reference,amount:formatMoney2(data.amount),additionalinfo:"Nissan GTR guest collection order",returnurl:origin+"/cart",resulturl:defaultWebhookUrl("paynow-webhook")});
  const url=guestPaynowUrl(result.browserurl);if(!url)return reply({error:"Payment requires review"},502);
  const saved=await db.rpc("record_guest_paynow_checkout",{p_intent_id:data.intent_id,p_checkout_url:url});
  if(saved.error||saved.data!==true)return reply({error:"Payment requires review; refresh the order status"},409);
  return reply({state:"redirect",checkout_url:url});
 }catch{return reply({error:"Payment initiation could not be confirmed. Contact the parts counter; do not repeat payment."},502);}
}
