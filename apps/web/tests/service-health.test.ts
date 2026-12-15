import assert from "node:assert/strict";
import {test} from "node:test";
import {parseServiceHealth,firstPartyMetrics,whatsappMetrics} from "../lib/service-health.ts";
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
