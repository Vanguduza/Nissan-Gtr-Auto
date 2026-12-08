import {test} from "node:test";
import assert from "node:assert/strict";
import {parseDispatchIntent,durableResponse} from "../../../../supabase/functions/delivery-dispatch-cycle/dispatch-route.ts";
import {dispatchQueueTick} from "../dispatch-queue.ts";
import type {Client} from "@temporalio/client";
import type {AssignRpcClient} from "../../../delivery/src/assign-bridge.ts";
const job="00000000-0000-4000-8000-000000000001";
const driver="00000000-0000-4000-8000-000000000002";
const request="00000000-0000-4000-8000-000000000003";
const run="00000000-0000-4000-8000-000000000004";
const url=new URL("http://fixture.invalid/dispatch");
test("production default queues real decisions and preserves options",()=>{
  const i=parseDispatchIntent({delivery_job_id:job,preferred_driver_id:driver,offer_timeout_seconds:75},url,false);
  assert.equal(i.route,"durable");assert.equal(i.preferredDriverId,driver);assert.equal(i.offerTimeoutSeconds,75);
  const r=durableResponse(i,{state:"queued",request_id:request,assignee_driver_id:null,preferred_driver_id:driver,offer_timeout_seconds:75,options_match:true});
  assert.equal(r.status,202);assert.equal(r.body.request_id,request);assert.equal(r.body.assignee_user_id,null);assert.equal(r.body.eta_source,null);
});
test("production simulated decisions are refused; explicit local simulation remains",()=>{
  const body={delivery_job_id:job,offer_decisions:["accept"]};
  assert.throws(()=>parseDispatchIntent(body,url,false),/local-test only/);
  assert.equal(parseDispatchIntent(body,url,true).route,"local_simulation");
});
test("explicit legacy immediate modes remain, conflicting flags rejected",()=>{
  assert.equal(parseDispatchIntent({delivery_job_id:job,autoAcceptOffers:true},url,false).route,"immediate");
  assert.equal(parseDispatchIntent({delivery_job_id:job,mode:"sql_auto"},url,false).route,"sql_auto");
  assert.throws(()=>parseDispatchIntent({delivery_job_id:job,autoAcceptOffers:true},new URL(url+"?autoAcceptOffers=false"),false),/conflicting/);
  assert.throws(()=>parseDispatchIntent({delivery_job_id:job,offer_timeout_seconds:0},url,false),/timeout/);
  assert.throws(()=>parseDispatchIntent({delivery_job_id:"not-a-uuid"},url,false),/invalid/);
});
test("existing options are not silently replaced; assigned and closed receipts are real",()=>{
  const i=parseDispatchIntent({delivery_job_id:job},url,false);
  const r=durableResponse(i,{state:"queued",request_id:request,assignee_driver_id:null,preferred_driver_id:driver,offer_timeout_seconds:75,options_match:false});
  assert.equal(r.status,409);assert.equal(r.body.request_id,request);assert.equal(r.body.preferred_driver_id,driver);
  assert.equal(durableResponse(i,{state:"assigned",request_id:null,assignee_driver_id:driver}).body.assignee_user_id,driver);
  assert.equal(durableResponse(i,{state:"closed",request_id:null,assignee_driver_id:null}).body.final_state,"closed");
  assert.throws(()=>durableResponse(i,{state:"queued",request_id:request,assignee_driver_id:driver}),/invalid/);
});
test("queue starts stable workflow with exact stored preferred courier and timeout",async()=>{
  const rpcNames:string[]=[];
  const db:AssignRpcClient={async rpc(name,args){
    rpcNames.push(name);
    if(name==="gtr_dispatch_pending_requests_v2")return {data:[{job_id:job,request_id:request,preferred_driver_id:driver,offer_timeout_seconds:75}],error:null};
    assert.deepEqual(args,{p_job_id:job,p_request_id:request,p_run_id:run});
    return {data:"done",error:null};
  }};
  const temporal={workflow:{
    async start(type:string,opts:Record<string,unknown>){
      assert.equal(type,"DeliveryDispatchWorkflow");
      assert.equal(opts.workflowId,"gtr-dispatch:"+request);
      assert.equal(opts.workflowIdReusePolicy,"REJECT_DUPLICATE");
      assert.deepEqual(opts.args,[{deliveryJobId:job,preferredDriverId:driver,offerTimeoutSeconds:75}]);
    },
    getHandle(id:string){return {async describe(){return {workflowId:id,type:"DeliveryDispatchWorkflow",taskQueue:"delivery",runId:run,status:{name:"COMPLETED"}};}};}
  }} as unknown as Client;
  await dispatchQueueTick(db,temporal,"delivery");
  assert.deepEqual(rpcNames,["gtr_dispatch_pending_requests_v2","gtr_dispatch_settle_request"]);
});
test("invalid stored options fail closed before any workflow starts",async()=>{
  const db:AssignRpcClient={async rpc(){return {data:[{job_id:job,request_id:request,preferred_driver_id:null,offer_timeout_seconds:999}],error:null};}};
  let started=false;
  const temporal={workflow:{async start(){started=true;}}} as unknown as Client;
  await assert.rejects(()=>dispatchQueueTick(db,temporal,"delivery"),/invalid dispatch request/);
  assert.equal(started,false);
});

