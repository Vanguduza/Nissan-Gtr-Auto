import { candidatesFromSuggestRows, type AssignRpcClient, type SuggestAssigneeRow } from "../../delivery/src/assign-bridge.ts";
import { isUuid, type DispatchReceipt, type DispatchState, type DurableDispatchActivities } from "./durable-contract.ts";

function receipt(data: unknown, allowed: readonly DispatchState[]): DispatchReceipt {
  if (!data || typeof data !== "object" || Array.isArray(data)) throw new Error("invalid dispatch RPC receipt");
  const row = data as Record<string, unknown>;
  if (typeof row.state !== "string" || !allowed.includes(row.state as DispatchState)) throw new Error("unexpected dispatch RPC state");
  if (row.state === "assigned" ? !isUuid(row.assignee_driver_id) : row.assignee_driver_id !== null) {
    throw new Error("invalid dispatch assignment identity");
  }
  return {state: row.state as DispatchState, assignee_driver_id: row.assignee_driver_id as string | null};
}

/** No synthetic decisions, and no fallback to immediate SQL assignment. */
export function createDurableDispatchActivities(client: AssignRpcClient): DurableDispatchActivities {
  async function call(fn: string, args: Record<string, unknown>, allowed: readonly DispatchState[]) {
    const { data, error } = await client.rpc(fn, args);
    if (error) throw new Error(fn + ": " + error.message);
    return receipt(data, allowed);
  }
  return {
    begin: (jobId, runId) => call("gtr_dispatch_begin", {p_job_id:jobId,p_run_id:runId}, ["ready","assigned","closed","queued"]),
    async listEligibleCouriers(jobId) {
      const { data,error } = await client.rpc("suggest_delivery_assignees",{p_delivery_job_id:jobId,p_limit:10});
      if (error) throw new Error("suggest_delivery_assignees: " + error.message);
      if (!Array.isArray(data)) throw new Error("invalid courier suggestions");
      const rows = data as SuggestAssigneeRow[];
      if (rows.some(r => !r || !isUuid(r.user_id))) throw new Error("invalid courier identity");
      return candidatesFromSuggestRows(rows.filter(r => r.status === "available" || r.status === "on_duty"));
    },
    offer: (jobId,runId,offerId,driverId,timeoutSeconds) => call("gtr_dispatch_offer",{p_job_id:jobId,p_run_id:runId,p_offer_id:offerId,p_driver_id:driverId,p_timeout_seconds:timeoutSeconds},["pending","reject","timeout","cancelled","assigned","closed"]),
    poll: (jobId,runId,offerId) => call("gtr_dispatch_poll",{p_job_id:jobId,p_run_id:runId,p_offer_id:offerId},["pending","reject","timeout","cancelled","assigned","closed"]),
    finish: (jobId,runId) => call("gtr_dispatch_finish",{p_job_id:jobId,p_run_id:runId},["queued","assigned","closed"]),
    cancel: (jobId,runId) => call("gtr_dispatch_cancel",{p_job_id:jobId,p_run_id:runId},["queued","assigned","closed"]),
  };
}

