import {assertEquals,assertRejects} from "jsr:@std/assert@1";
import {sendSms} from "./sms_gateway.ts";
const token="test-key-not-live";
async function withFetch(mock:typeof fetch,run:()=>Promise<void>){
  const original=globalThis.fetch;globalThis.fetch=mock;
  try{await run();}finally{globalThis.fetch=original;}
}
Deno.test("SMSGate private-server API uses documented payload and scoped token",async()=>{
  await withFetch(async(input,init)=>{
    const req=new Request(input,init);assertEquals(req.url,"https://sms.example.test/api/3rdparty/v1/messages");
    assertEquals(req.headers.get("Authorization"),"Bearer "+token);
    assertEquals(await req.json(),{phoneNumbers:["+263770000001"],textMessage:{text:"Fixture"}});
    return new Response(JSON.stringify({id:"fixture",state:"Pending"}),{status:202});
  },async()=>{assertEquals((await sendSms({apiKey:token,baseUrl:"https://sms.example.test/api/3rdparty/v1",sender:null},"263770000001","Fixture")).messageId,"fixture");});
});
Deno.test("SMSGate local mode uses private HTTPS /message route and Basic credentials",async()=>{
  const key="Basic "+btoa("fixture:password");
  await withFetch(async(input,init)=>{
    const req=new Request(input,init);assertEquals(req.url,"https://sms.example.test/message");
    assertEquals(req.headers.get("Authorization"),key);
    assertEquals(await req.json(),{phoneNumbers:["+263770000001"],textMessage:{text:"Fixture"}});
    return new Response(JSON.stringify({id:"fixture-local",state:"Pending"}),{status:202});
  },async()=>{assertEquals((await sendSms({apiKey:key,baseUrl:"https://sms.example.test/message",sender:null},"+263770000001","Fixture")).messageId,"fixture-local");});
});
Deno.test("unconfirmed submissions and insecure credentials fail closed",async()=>{
  const config={apiKey:token,baseUrl:"https://sms.example.test/3rdparty/v1",sender:null};
  await withFetch(async()=>new Response("{}",{status:202}),async()=>{
    await assertRejects(()=>sendSms(config,"+263770000001","Fixture"),Error,"receipt missing");
    await assertRejects(()=>sendSms({...config,baseUrl:"http://sms.example.test/3rdparty/v1"},"+263770000001","Fixture"),Error,"HTTPS");
    await assertRejects(()=>sendSms({...config,baseUrl:"https://sms.example.test/message"},"+263770000001","Fixture"),Error,"Basic");
  });
});
Deno.test("existing generic API remains compatible",async()=>{
  await withFetch(async(input,init)=>{
    const req=new Request(input,init);assertEquals(req.url,"https://sms.example.test/v1/messages");
    assertEquals(req.headers.get("Authorization"),"Bearer "+token);
    assertEquals(await req.json(),{to:"+263770000001",from:"GTRAuto",text:"Fixture"});
    return new Response(JSON.stringify({message_id:"existing"}),{status:200});
  },async()=>{assertEquals((await sendSms({apiKey:token,baseUrl:"https://sms.example.test/v1",sender:"GTRAuto"},"+263770000001","Fixture")).messageId,"existing");});
});

