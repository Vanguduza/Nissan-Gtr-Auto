import assert from "node:assert/strict";
import { test } from "node:test";
import { CHAT_ALERT_PAGE_SIZE, loadCustomerChatAlerts, markChatAlertsRead, parseUnreadCount, type AlertThread } from "../lib/customer-chat-alerts.ts";

const user="customer-a";
const thread=(id:string,overrides:Partial<AlertThread>={}):AlertThread=>({
  id,customer_user_id:user,subject:"",kind:"support",last_message_at:null,...overrides,
});
test("lists only actual unread owned conversations and respects server page boundaries",async()=>{
  const rows=Array.from({length:CHAT_ALERT_PAGE_SIZE+1},(_,i)=>thread("t"+i,{subject:i===0?"Part enquiry":null,kind:"parts"}));
  const calls:string[]=[];
  let range:number[]=[];
  const result=await loadCustomerChatAlerts({
    async listOwnedThreads(uid,from,to){assert.equal(uid,user);range=[from,to];return rows;},
    async unreadCount(id){calls.push(id);return id==="t0"?"3":id==="t1"?1:0;},
  },user,2);
  assert.deepEqual(range,[50,75]);
  assert.equal(result.hasMore,true);
  assert.equal(calls.length,25);
  assert.deepEqual(result.alerts.map(a=>[a.threadId,a.unread,a.title]),[["t0",3,"Part enquiry"],["t1",1,"Parts inquiry"]]);
});
test("ownership errors and duplicate thread rows fail before count requests",async()=>{
  for(const rows of [[thread("wrong",{customer_user_id:"other"})],[thread("same"),thread("same")]]){
    let counts=0;
    await assert.rejects(()=>loadCustomerChatAlerts({
      async listOwnedThreads(){return rows;},
      async unreadCount(){counts++;return 1;},
    },user,0),/ownership/);
    assert.equal(counts,0);
  }
});
test("invalid count and failed RPC cannot produce a false empty inbox",async()=>{
  for(const v of [null,undefined,"",-1,"-1",1.5,Number.NaN,Infinity,"9007199254740993"]){
    assert.throws(()=>parseUnreadCount(v),/Invalid unread count/);
  }
  await assert.rejects(()=>loadCustomerChatAlerts({
    async listOwnedThreads(){return [thread("t")];},
    async unreadCount(){throw new Error("offline");},
  },user,0),/offline/);
});
test("mark only listed unread threads, reporting partial failure truthfully",async()=>{
  const page=await loadCustomerChatAlerts({
    async listOwnedThreads(){return [thread("a"),thread("b"),thread("read")];},
    async unreadCount(id){return id==="read"?0:2;},
  },user,0);
  const sent:string[]=[];
  const result=await markChatAlertsRead(page,()=>true,async id=>{
    sent.push(id);
    if(id==="b") throw new Error("offline");
  });
  assert.deepEqual(sent,["a","b"]);
  assert.deepEqual(result,{marked:1,failed:1,interrupted:false});
});
test("session change stops further acknowledgements",async()=>{
  const page=await loadCustomerChatAlerts({
    async listOwnedThreads(){return [thread("a"),thread("b")];},
    async unreadCount(){return 1;},
  },user,0);
  let current=true;
  const sent:string[]=[];
  const result=await markChatAlertsRead(page,()=>current,async id=>{sent.push(id);current=false;});
  assert.deepEqual(sent,["a"]);
  assert.deepEqual(result,{marked:1,failed:0,interrupted:true});
});

