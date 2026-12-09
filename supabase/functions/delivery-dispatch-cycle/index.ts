/**
 * Authenticated dispatch entrypoint. Default FIFO calls the persistent request
 * queue; only explicit legacy immediate mode can assign without courier consent.
 * Caller-provided simulation decisions are restricted to explicitly local tests.
 * No Fleetbase. No ZIMRA.
 */
import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient, type SupabaseClient } from "npm:@supabase/supabase-js@2";
import { assertWorkerSecret } from "../_shared/worker_auth.ts";
import { allowUnverifiedLocal } from "../_shared/local_env.ts";
import { parseDispatchIntent, durableResponse } from "./dispatch-route.ts";

type SuggestRow = {
  user_id: string;
  distance_m: number | null;
  open_jobs: number | null;
  capacity: number | null;
  status: string;
};

type OfferDecision = "accept" | "reject" | "timeout";

type CourierCandidate = {
  driverId: string;
  rankScore: number;
  available: boolean;
};

/** Mirror `candidatesFromSuggestRows` — rank by distance then load. */
function candidatesFromSuggestRows(rows: SuggestRow[]): CourierCandidate[] {
  return rows
    .map((r) => {
      const dist = r.distance_m ?? 1_000_000;
      const load = r.open_jobs ?? 0;
      return {
        driverId: r.user_id,
        rankScore: dist + load * 1000,
        available:
          r.status === "available" ||
          r.status === "on_duty",
      };
    })
    .sort((a, b) => a.rankScore - b.rankScore);
}

/** Mirror `selectNextCourierOffer`. */
function selectNextCourierOffer(input: {
  candidates: CourierCandidate[];
  alreadyTriedDriverIds?: string[];
}): { kind: "offered"; driverId: string } | { kind: "fifo_queued" } {
  const tried = new Set(input.alreadyTriedDriverIds ?? []);
  const eligible = input.candidates
    .filter((c) => c.available && !tried.has(c.driverId))
    .sort((a, b) => a.rankScore - b.rankScore);
  if (eligible.length === 0) return { kind: "fifo_queued" };
  return { kind: "offered", driverId: eligible[0]!.driverId };
}

/** Mirror `applyOfferDecision` — reject|timeout → requeue remaining. */
function applyOfferDecision(input: {
  decision: OfferDecision;
  currentDriverId: string;
  candidates: CourierCandidate[];
  alreadyTriedDriverIds?: string[];
}):
  | { kind: "accepted"; driverId: string }
  | { kind: "fifo_queued" }
  | { kind: "requeued"; triedDriverIds: string[] } {
  if (input.decision === "accept") {
    return { kind: "accepted", driverId: input.currentDriverId };
  }
  const tried = [...(input.alreadyTriedDriverIds ?? []), input.currentDriverId];
  const next = selectNextCourierOffer({
    candidates: input.candidates,
    alreadyTriedDriverIds: tried,
  });
  if (next.kind === "fifo_queued") return next;
  return { kind: "requeued", triedDriverIds: tried };
}

/**
 * Legacy explicit immediate mode or explicitly local simulation only.
 * Production explicit courier acceptance uses the persistent Temporal request.
 */
async function runFifoOfferCycle(
  supabase: SupabaseClient,
  jobId: string,
  opts: {
    autoAcceptOffers: boolean;
    offerTimeoutSeconds: number;
    offerDecisions: OfferDecision[] | null;
    preferredDriverId?: string | null;
  },
): Promise<{
  assignee_user_id: string | null;
  final_state: string;
  autoAcceptOffers: boolean;
}> {
  const suggest = await supabase.rpc("suggest_delivery_assignees", {
    p_delivery_job_id: jobId,
    p_limit: 10,
  });
  if (suggest.error) throw new Error(suggest.error.message);

  const rows = (Array.isArray(suggest.data) ? suggest.data : []) as SuggestRow[];
  let candidates = candidatesFromSuggestRows(rows);

  if (opts.preferredDriverId) {
    const pref = opts.preferredDriverId;
    candidates = [
      ...candidates.filter((c) => c.driverId === pref),
      ...candidates.filter((c) => c.driverId !== pref),
    ];
  }

  const decisions = opts.offerDecisions ? [...opts.offerDecisions] : null;
  const autoAccept = opts.autoAcceptOffers === true;
  const tried: string[] = [];

  for (;;) {
    const pick = selectNextCourierOffer({
      candidates,
      alreadyTriedDriverIds: tried,
    });

    if (pick.kind === "fifo_queued") {
      // Soft FIFO: SQL `_try_auto_assign_delivery_job` retries later (package enqueueFifo).
      if (!autoAccept) {
        return { assignee_user_id:null,final_state:"fifo_queued",autoAcceptOffers:false };
      }
      const result = await supabase.rpc("_try_auto_assign_delivery_job", {
        p_delivery_job_id: jobId,
      });
      if (result.error) throw new Error(result.error.message);
      return {
        assignee_user_id: typeof result.data === "string" ? result.data : null,
        final_state: result.data ? "accepted" : "fifo_queued",
        autoAcceptOffers: autoAccept,
      };
    }

    // sendOffer stub — offer rows / push live in Temporal worker (§H).
    let decision: OfferDecision;
    if (decisions && decisions.length > 0) {
      decision = decisions.shift()!;
    } else {
      decision = autoAccept ? "accept" : "timeout";
    }

    const outcome = applyOfferDecision({
      decision,
      currentDriverId: pick.driverId,
      candidates,
      alreadyTriedDriverIds: tried,
    });

    if (outcome.kind === "accepted") {
      const assign = await supabase.rpc("assign_delivery_job", {
        p_delivery_job_id: jobId,
        p_assignee_user_id: outcome.driverId,
        p_override: false,
      });
      if (assign.error) throw new Error(assign.error.message);
      return {
        assignee_user_id: outcome.driverId,
        final_state: "accepted",
        autoAcceptOffers: autoAccept,
      };
    }

    if (outcome.kind === "fifo_queued") {
      if (!autoAccept) {
        return { assignee_user_id:null,final_state:"fifo_queued",autoAcceptOffers:false };
      }
      const result = await supabase.rpc("_try_auto_assign_delivery_job", {
        p_delivery_job_id: jobId,
      });
      if (result.error) throw new Error(result.error.message);
      return {
        assignee_user_id: typeof result.data === "string" ? result.data : null,
        final_state: result.data ? "accepted" : "fifo_queued",
        autoAcceptOffers: autoAccept,
      };
    }

    tried.push(...outcome.triedDriverIds);
  }
}

function json(body: Record<string,unknown>,status=200):Response {
  return new Response(JSON.stringify(body),{status,headers:{"Content-Type":"application/json"}});
}

Deno.serve(async (req) => {
  try {
    const denied=assertWorkerSecret(req);
    if(denied)return denied;
    if(req.method!=="POST")return json({error:"POST required"},405);
    let intent:ReturnType<typeof parseDispatchIntent>;
    try {
      const body=await req.text();
      if(body.length>16384)throw new Error("Dispatch request exceeds size limit");
      intent=parseDispatchIntent(body.trim()?JSON.parse(body):{},new URL(req.url),allowUnverifiedLocal("WORKER_ALLOW_UNVERIFIED_LOCAL"));
    } catch(error) {
      return json({error:error instanceof Error?error.message:"Invalid dispatch request"},400);
    }
    const supabase=createClient(Deno.env.get("SUPABASE_URL")!,Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
    if(intent.route==="durable"){
      const {data,error}=await supabase.rpc("gtr_dispatch_request_with_options",{
        p_job_id:intent.jobId,p_preferred_driver_id:intent.preferredDriverId,p_offer_timeout_seconds:intent.offerTimeoutSeconds,
      });
      if(error)return json({error:error.message},400);
      const receipt=durableResponse(intent,data);
      return json(receipt.body,receipt.status);
    }
    if(intent.route==="sql_auto"){
      const {data,error}=await supabase.rpc("_try_auto_assign_delivery_job",{p_delivery_job_id:intent.jobId});
      if(error)return json({error:error.message},400);
      return json({delivery_job_id:intent.jobId,mode:intent.mode,dispatch_mode:"legacy_sql_auto",
        autoAcceptOffers:true,assignee_user_id:data??null,final_state:data?"accepted":"fifo_queued",eta_source:null});
    }
    const result=await runFifoOfferCycle(supabase,intent.jobId,{
      autoAcceptOffers:intent.autoAcceptOffers,
      offerTimeoutSeconds:intent.offerTimeoutSeconds,
      offerDecisions:intent.offerDecisions,
      preferredDriverId:intent.preferredDriverId,
    });
    return json({delivery_job_id:intent.jobId,mode:intent.mode,
      dispatch_mode:intent.route==="local_simulation"?"local_simulation":"legacy_immediate",
      autoAcceptOffers:result.autoAcceptOffers,assignee_user_id:result.assignee_user_id,
      final_state:result.final_state,eta_source:null,offer_timeout_seconds:intent.offerTimeoutSeconds});
  } catch(error) {
    return json({error:error instanceof Error?error.message:"Dispatch failed"},500);
  }
});
