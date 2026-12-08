import { Client, WorkflowExecutionAlreadyStartedError } from "@temporalio/client";
import { setTimeout as delay } from "node:timers/promises";
import type { AssignRpcClient } from "../../delivery/src/assign-bridge.ts";
import { isUuid } from "./durable-contract.ts";
import { DELIVERY_DISPATCH_WORKFLOW } from "./workflow-types.ts";

const TERMINAL = new Set(["COMPLETED","FAILED","CANCELLED","TERMINATED","TIMED_OUT"]);
type Request = {job_id:string;request_id:string;preferred_driver_id:string|null;offer_timeout_seconds:number};

/** Same durable request => same Temporal workflow ID, even across worker restarts. */
export async function dispatchQueueTick(db: AssignRpcClient, temporal: Client, taskQueue: string): Promise<void> {
  const {data,error}=await db.rpc("gtr_dispatch_pending_requests_v2",{p_limit:20});
  if(error) throw new Error(error.message);
  if(!Array.isArray(data)) throw new Error("invalid dispatch request list");
  for(const row of data as Request[]) {
    if(!row || !isUuid(row.job_id) || !isUuid(row.request_id) ||
       (row.preferred_driver_id!==null && !isUuid(row.preferred_driver_id)) ||
       !Number.isInteger(row.offer_timeout_seconds) || row.offer_timeout_seconds<1 || row.offer_timeout_seconds>300)
      throw new Error("invalid dispatch request identity or options");
    const id="gtr-dispatch:"+row.request_id;
    try {
      try {
        await temporal.workflow.start(DELIVERY_DISPATCH_WORKFLOW,{
          workflowId:id,taskQueue,workflowIdReusePolicy:"REJECT_DUPLICATE",
          workflowExecutionTimeout:"6 hours",
          args:[{deliveryJobId:row.job_id,preferredDriverId:row.preferred_driver_id,offerTimeoutSeconds:row.offer_timeout_seconds}],
        });
      } catch(e) {
        if(!(e instanceof WorkflowExecutionAlreadyStartedError)) throw e;
      }
      const execution=await temporal.workflow.getHandle(id).describe();
      if(execution.workflowId!==id || execution.type!==DELIVERY_DISPATCH_WORKFLOW || execution.taskQueue!==taskQueue || !isUuid(execution.runId)) throw new Error("dispatch execution identity mismatch");
      if(TERMINAL.has(execution.status.name)){
        const result=await db.rpc("gtr_dispatch_settle_request",{p_job_id:row.job_id,p_request_id:row.request_id,p_run_id:execution.runId});
        if(result.error) throw new Error(result.error.message);
        if(!["done","gone","stale","owned","requeued"].includes(String(result.data))) throw new Error("invalid dispatch settlement receipt");
      }
    } catch(e) {
      // Unknown execution state is retained for retry, never assigned via fallback.
      console.warn("dispatch request needs retry",{requestId:row.request_id,error:e instanceof Error?e.message:String(e)});
    }
  }
}

export async function runDispatchQueue(db: AssignRpcClient, temporal: Client, taskQueue:string, signal:AbortSignal):Promise<void>{
  while(!signal.aborted){
    try { await dispatchQueueTick(db,temporal,taskQueue); }
    catch(e){ console.warn("dispatch queue read failed",e instanceof Error?e.message:String(e)); }
    try { await delay(2000,undefined,{signal}); }
    catch(e){if(!signal.aborted)throw e;}
  }
}
