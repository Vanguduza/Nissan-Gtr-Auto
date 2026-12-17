import assert from "node:assert/strict";
import {test} from "node:test";
import {parseServiceHealth,firstPartyMetrics,whatsappMetrics,formatMedianReply} from "../lib/service-health.ts";
const first_party=Object.fromEntries(firstPartyMetrics.map(([key])=>[key,2]));
const whatsapp=Object.fromEntries(whatsappMetrics.map(([key])=>[key,1]));
const raw={checked_at:"2026-12-15T08:00:00Z",window_start:"2026-12-14T08:00:00Z",first_party,whatsapp};
test("service metrics accept exact numeric projections, not private fields or combined channel totals",()=>{
 const result=parseServiceHealth({...raw,first_party:{...first_party,customer_id:"private"}},true);
 assert.deepEqual(result?.firstParty,first_party);
 assert.deepEqual(result?.whatsapp,whatsapp);
 assert.equal(parseServiceHealth(raw,false)?.whatsapp,null);
});
test("missing, invalid, or unavailable metrics never become false zeroes",()=>{
 for(const v of [null,undefined,"0",-1,Infinity,1.5]){
  assert.equal(parseServiceHealth({...raw,first_party:{...first_party,active_threads:v}},true),null);
 }
 assert.equal(parseServiceHealth({...raw,whatsapp:null},true),null);
 assert.equal(parseServiceHealth({...raw,window_start:raw.checked_at},true),null);
});

const seven_days={opened_threads:6,customer_threads:4,replied_threads:3,median_reply_seconds:125};
const thirty_days={opened_threads:12,customer_threads:9,replied_threads:7,median_reply_seconds:3600};
test("first reply history preserves cohorts and does not infer missing or unanswered response times",()=>{
 const parsed=parseServiceHealth({...raw,first_response_history:{seven_days,thirty_days}},true);
 assert.deepEqual(parsed?.responseHistory?.sevenDays,{openedThreads:6,customerThreads:4,repliedThreads:3,medianReplySeconds:125});
 assert.equal(parsed?.responseHistory?.thirtyDays.medianReplySeconds,3600);
 assert.equal(parseServiceHealth(raw,true)?.responseHistory,null);
 const empty={opened_threads:1,customer_threads:1,replied_threads:0,median_reply_seconds:null};
 const unanswered=parseServiceHealth({...raw,first_response_history:{seven_days:empty,thirty_days:empty}},true);
 assert.equal(unanswered?.responseHistory?.sevenDays.medianReplySeconds,null);
 for(const invalid of [
  {...seven_days,replied_threads:5},
  {...seven_days,customer_threads:7},
  {...seven_days,median_reply_seconds:null},
  {...seven_days,median_reply_seconds:-1},
  {...seven_days,median_reply_seconds:8*86400},
  {...seven_days,replied_threads:0,median_reply_seconds:0},
  {...seven_days,opened_threads:13},
 ]){
  assert.equal(parseServiceHealth({...raw,first_response_history:{seven_days:invalid,thirty_days}},true)?.responseHistory,null);
 }
 assert.equal(formatMedianReply(null),"No replies recorded");
 assert.equal(formatMedianReply(0),"0 sec");
 assert.equal(formatMedianReply(125),"2 min 5 sec");
 assert.equal(formatMedianReply(3600),"1 hr 0 min");
});
