/** Pure route selection and durable queue receipt validation. No service access. */
type Decision = "accept" | "reject" | "timeout";
export type DispatchIntent = {
  jobId: string;
  mode: "sql_auto" | "fifo_cycle";
  route: "sql_auto" | "immediate" | "durable" | "local_simulation";
  autoAcceptOffers: boolean;
  preferredDriverId: string | null;
  offerTimeoutSeconds: number;
  offerDecisions: Decision[] | null;
};
function uuid(value: unknown): value is string {
  return typeof value==="string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}
function require(condition: unknown, message: string): asserts condition {
  if(!condition) throw new Error(message);
}
export function parseDispatchIntent(raw: unknown,url: URL,localSimulationAllowed: boolean): DispatchIntent {
  require(raw!==null && typeof raw==="object" && !Array.isArray(raw),"JSON object required");
  const body=raw as Record<string,unknown>;
  const queryJob=url.searchParams.get("delivery_job_id");
  const bodyJob=body.delivery_job_id;
  require(bodyJob===undefined || uuid(bodyJob),"invalid delivery_job_id");
  require(queryJob===null || uuid(queryJob),"invalid delivery_job_id");
  require(bodyJob===undefined || queryJob===null || String(bodyJob).toLowerCase()===queryJob.toLowerCase(),"conflicting delivery job identities");
  const jobId=bodyJob??queryJob;
  require(uuid(jobId),"delivery_job_id required");
  const queryMode=url.searchParams.get("mode");
  require(queryMode===null || queryMode==="sql_auto" || queryMode==="fifo_cycle","invalid dispatch mode");
  require(body.mode===undefined || body.mode==="sql_auto" || body.mode==="fifo_cycle","invalid dispatch mode");
  require(queryMode===null || body.mode===undefined || body.mode===queryMode,"conflicting dispatch modes");
  const mode=(body.mode??queryMode??"fifo_cycle") as DispatchIntent["mode"];
  const flags: boolean[]=[];
  for(const k of ["autoAcceptOffers","auto_accept_offers"]){
    if(body[k]!==undefined){
      require(typeof body[k]==="boolean","invalid auto-accept flag");
      flags.push(body[k]);
    }
    for(const q of url.searchParams.getAll(k)){
      require(["true","false","1","0"].includes(q),"invalid auto-accept flag");
      flags.push(q==="true" || q==="1");
    }
  }
  require(flags.every(v=>v===flags[0]),"conflicting auto-accept flags");
  const autoAcceptOffers=flags[0]??false;
  const preferred=body.preferred_driver_id??null;
  require(preferred===null || uuid(preferred),"invalid preferred_driver_id");
  const timeout=body.offer_timeout_seconds??30;
  require(typeof timeout==="number" && Number.isInteger(timeout) && timeout>=1 && timeout<=300,"offer timeout must be 1–300 seconds");
  const hasDecisions=Object.hasOwn(body,"offer_decisions") || Object.hasOwn(body,"offerDecisions");
  let offerDecisions:Decision[]|null=null;
  if(hasDecisions){
    require(localSimulationAllowed && mode==="fifo_cycle","simulated courier decisions are local-test only");
    require(!(Object.hasOwn(body,"offer_decisions") && Object.hasOwn(body,"offerDecisions")),"conflicting simulated decision fields");
    const d=body.offer_decisions??body.offerDecisions;
    require(Array.isArray(d) && d.length>=1 && d.length<=50 && d.every(x=>["accept","reject","timeout"].includes(x)),"invalid simulated decisions");
    offerDecisions=d as Decision[];
  }
  return {
    jobId:jobId.toLowerCase(),mode,
    route:mode==="sql_auto"?"sql_auto":offerDecisions?"local_simulation":autoAcceptOffers?"immediate":"durable",
    autoAcceptOffers:mode==="sql_auto" || autoAcceptOffers,
    preferredDriverId:preferred===null?null:preferred.toLowerCase(),offerTimeoutSeconds:timeout,offerDecisions,
  };
}

export function durableResponse(intent:DispatchIntent,data:unknown):{status:number;body:Record<string,unknown>} {
  require(data!==null && typeof data==="object" && !Array.isArray(data),"invalid dispatch request receipt");
  const row=data as Record<string,unknown>;
  const base={delivery_job_id:intent.jobId,mode:intent.mode,dispatch_mode:"durable_request",autoAcceptOffers:false,workflow:"DeliveryDispatchWorkflow",eta_source:null};
  if(row.state==="closed"){
    require(row.request_id===null && row.assignee_driver_id===null,"invalid closed receipt");
    return {status:200,body:{...base,request_id:null,assignee_user_id:null,final_state:"closed"}};
  }
  if(row.state==="assigned"){
    require(row.request_id===null && uuid(row.assignee_driver_id),"invalid assigned receipt");
    return {status:200,body:{...base,request_id:null,assignee_user_id:row.assignee_driver_id,final_state:"accepted"}};
  }
  require(row.state==="queued" && uuid(row.request_id) && row.assignee_driver_id===null,"invalid queued receipt");
  require(row.preferred_driver_id===null || uuid(row.preferred_driver_id),"invalid preferred courier receipt");
  require(typeof row.offer_timeout_seconds==="number" && Number.isInteger(row.offer_timeout_seconds) && row.offer_timeout_seconds>=1 && row.offer_timeout_seconds<=300,"invalid offer timeout receipt");
  require(typeof row.options_match==="boolean","missing request option disposition");
  const matches=row.preferred_driver_id===intent.preferredDriverId && row.offer_timeout_seconds===intent.offerTimeoutSeconds;
  require(row.options_match===matches,"inconsistent request option disposition");
  const body={...base,request_id:row.request_id,assignee_user_id:null,final_state:"fifo_queued",preferred_driver_id:row.preferred_driver_id,offer_timeout_seconds:row.offer_timeout_seconds};
  return row.options_match?{status:202,body}:{status:409,body:{...body,error:"An existing dispatch request retains different options"}};
}

